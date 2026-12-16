import type {
  AppCommandId,
  CommandBinding,
  CommandBindingOverrides,
  CommandDefinition,
} from "../domain/contracts";
import { isMacOs, isWindows } from "../services/platform";

export type { CommandBindingOverrides };

const BINDING_KEY_TO_KEYMAP_TOKEN: Record<string, string> = {
  Up: "arrowup",
  Left: "arrowleft",
  Right: "arrowright",
  Down: "arrowdown",
  Tab: "tab",
  Space: " ",
};

const KEYMAP_TOKEN_TO_BINDING_KEY: Record<string, string> = {
  arrowup: "Up",
  arrowleft: "Left",
  arrowright: "Right",
  arrowdown: "Down",
  tab: "Tab",
  " ": "Space",
};

const MODIFIER_ONLY_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

/** US-layout character of each printable physical key that is not a letter or digit. */
const PHYSICAL_PUNCTUATION_KEYS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** Lowercase US-layout character printed on the physical key `code`, or null. */
function physicalKeyCharacter(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3).toLowerCase();
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  return PHYSICAL_PUNCTUATION_KEYS[code] ?? null;
}

/**
 * The physical key of a Cmd / Ctrl / Alt chord, as the lowercase US-layout
 * character bindings use, for when `event.key` is a different character:
 * - Option changes the character on macOS even with Cmd held: Cmd+Alt+P
 *   arrives as "π", Cmd+Alt+[ as "“", Cmd+Alt+1 as "¡".
 * - With Ctrl, Shift is applied: Ctrl+Shift+[ arrives as "{", Ctrl+Shift+, as "<".
 * - Non-Latin layouts report their own letters (Cmd+Я on a Russian layout).
 * Read from `event.code`, which always names the physical key (`keyCode` does
 * not: macOS reports Cmd+Alt+N with the backtick key's code). Null for chords
 * without Cmd, Ctrl or Alt, for named keys (arrows, F-keys, Tab), and for
 * Ctrl+Alt on Windows, where it is AltGr and types characters.
 */
export function chordPhysicalKey(event: KeyboardEvent): string | null {
  if (!event.metaKey && !event.ctrlKey && !event.altKey) {
    return null;
  }
  if (event.ctrlKey && event.altKey && !event.metaKey && isWindows()) {
    return null;
  }
  if (event.key.length !== 1 && event.key !== "Dead" && event.key !== "Unidentified") {
    return null;
  }
  return physicalKeyCharacter(event.code ?? "");
}

export function bindingToKeymapToken(binding: string, platform: "mac" | "windows"): string | null {
  if (binding === "none") {
    return null;
  }

  const parts = binding.split("+");
  const keyPart = parts[parts.length - 1] ?? "";
  const modifierParts = parts.slice(0, -1);
  const tokens: string[] = [];

  for (const modifier of modifierParts) {
    if (modifier === "Cmd") {
      // On Windows, hand-edited "Cmd+…" bindings must not collapse to a bare
      // key token (which would match every unmodified keypress). Treat Cmd as
      // Ctrl, the platform primary accelerator.
      tokens.push(platform === "mac" ? "Meta" : "Ctrl");
    } else if (modifier === "Ctrl") {
      tokens.push("Ctrl");
    } else if (modifier === "Shift") {
      tokens.push("Shift");
    } else if (modifier === "Alt") {
      tokens.push("Alt");
    }
  }

  const keyToken = BINDING_KEY_TO_KEYMAP_TOKEN[keyPart] ?? keyPart.toLowerCase();
  tokens.push(keyToken);
  return tokens.join("+");
}

export type KeymapPlatform = "mac" | "windows";

/** Platform whose bindings apply here: macOS uses `mac`, everything else `windows`. */
export function currentKeymapPlatform(): KeymapPlatform {
  return isMacOs() ? "mac" : "windows";
}

/**
 * Keymap token → command for one platform's bindings. Only that platform's
 * column applies: on macOS the Windows bindings (Ctrl+N, Ctrl+P, Ctrl+D, …)
 * are not shortcuts, so those chords keep their macOS text-editing meaning.
 */
export function expandPlatformKeymaps(
  definitions: CommandDefinition[],
  platform: KeymapPlatform,
): Record<string, AppCommandId> {
  const keymap: Record<string, AppCommandId> = {};
  for (const definition of definitions) {
    if (!definition.binding) {
      continue;
    }
    const token = bindingToKeymapToken(definition.binding[platform], platform);
    if (token) {
      keymap[token] = definition.id;
    }
  }
  // Alternate chords never take a chord another command's binding owns.
  for (const definition of definitions) {
    for (const alternate of definition.alternateBindings?.[platform] ?? []) {
      const token = bindingToKeymapToken(alternate, platform);
      if (token && !(token in keymap)) {
        keymap[token] = definition.id;
      }
    }
  }
  return keymap;
}

const MENU_NAMED_KEYS = new Set([
  "Up", "Down", "Left", "Right", "Tab", "Space", "Enter", "Escape", "Backspace",
  "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
]);
const MENU_CHARACTER_KEY = /^[A-Za-z0-9`\\[\],=\-.';/]$/;
const MENU_FUNCTION_KEY = /^F([1-9]|1[0-9]|2[0-4])$/;

/**
 * The native menu accelerator for a binding, or null when the binding is
 * "none" or uses a key the native menu cannot show. Binding strings already
 * use the menu's syntax; on Windows/Linux "Cmd" means the platform primary
 * (Ctrl), as in `bindingToKeymapToken`.
 */
export function bindingToMenuAccelerator(binding: string, platform: KeymapPlatform): string | null {
  if (!binding || binding === "none") {
    return null;
  }
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  if (!MENU_NAMED_KEYS.has(key) && !MENU_CHARACTER_KEY.test(key) && !MENU_FUNCTION_KEY.test(key)) {
    return null;
  }
  const modifiers: string[] = [];
  for (const modifier of parts) {
    const name = modifier === "Cmd" && platform === "windows" ? "Ctrl" : modifier;
    if (!["Cmd", "Ctrl", "Alt", "Shift"].includes(name)) {
      return null;
    }
    if (!modifiers.includes(name)) {
      modifiers.push(name);
    }
  }
  return [...modifiers, key].join("+");
}

export function getEffectiveBinding(
  definition: CommandDefinition,
  overrides: CommandBindingOverrides,
): CommandBinding | undefined {
  if (!definition.binding) {
    return undefined;
  }
  const override = overrides[definition.id];
  return {
    mac: override?.mac ?? definition.binding.mac,
    windows: override?.windows ?? definition.binding.windows,
  };
}

export function mergeCommandDefinitionsWithOverrides(
  definitions: CommandDefinition[],
  overrides: CommandBindingOverrides,
): CommandDefinition[] {
  return definitions.map((definition) => {
    const binding = getEffectiveBinding(definition, overrides);
    if (!binding) {
      return definition;
    }
    const override = overrides[definition.id];
    let alternateBindings = definition.alternateBindings;
    if (alternateBindings && (override?.mac || override?.windows)) {
      // An overridden platform drops its default alternates with the default.
      alternateBindings = { ...alternateBindings };
      if (override.mac) delete alternateBindings.mac;
      if (override.windows) delete alternateBindings.windows;
    }
    return { ...definition, binding, alternateBindings };
  });
}

export interface ShortcutCommandRow {
  id: AppCommandId;
  label: string;
  binding: CommandBinding;
  /** Extra default chords that run this command on the current platform. */
  alternates: string[];
  isCustomized: boolean;
}

export function listShortcutCommands(
  definitions: CommandDefinition[],
  overrides: CommandBindingOverrides,
): ShortcutCommandRow[] {
  const platform = currentKeymapPlatform();
  const merged = mergeCommandDefinitionsWithOverrides(definitions, overrides);
  const keymap = expandPlatformKeymaps(merged, platform);
  const rows: ShortcutCommandRow[] = [];

  for (const definition of merged) {
    const binding = definition.binding;
    if (!binding || binding[platform] === "none") {
      continue;
    }
    // Only alternates that still reach this command (not taken by another binding).
    const alternates = (definition.alternateBindings?.[platform] ?? []).filter((alternate) => {
      const token = bindingToKeymapToken(alternate, platform);
      return token !== null && keymap[token] === definition.id;
    });
    rows.push({
      id: definition.id,
      label: definition.label,
      binding,
      alternates,
      isCustomized: Boolean(overrides[definition.id]?.[platform]),
    });
  }

  return rows.sort((left, right) => left.label.localeCompare(right.label));
}

export function formatBindingForDisplay(binding: string): string {
  return formatBindingForPlatform(binding, isMacOs() ? "mac" : "windows");
}

export function formatBindingForPlatform(
  binding: string,
  platform: "mac" | "windows",
): string {
  if (binding === "none") {
    return "None";
  }
  if (platform === "mac") {
    return formatMacBinding(binding);
  }
  return binding;
}

/** macOS modifier symbols in the order menus show them: ⌃ ⌥ ⇧ ⌘. */
const MAC_MODIFIER_SYMBOLS: ReadonlyArray<readonly [string, string]> = [
  ["Ctrl+", "⌃"],
  ["Alt+", "⌥"],
  ["Shift+", "⇧"],
  ["Cmd+", "⌘"],
];

function formatMacBinding(binding: string): string {
  const held = new Set<string>();
  let rest = binding;
  for (let stripped = true; stripped; ) {
    stripped = false;
    for (const [prefix] of MAC_MODIFIER_SYMBOLS) {
      if (rest.startsWith(prefix) && rest.length > prefix.length) {
        held.add(prefix);
        rest = rest.slice(prefix.length);
        stripped = true;
      }
    }
  }
  const symbols = MAC_MODIFIER_SYMBOLS.filter(([prefix]) => held.has(prefix))
    .map(([, symbol]) => symbol)
    .join("");
  return symbols + rest;
}

function formatBindingKeyFromKeyboard(key: string): string | null {
  if (MODIFIER_ONLY_KEYS.has(key)) {
    return null;
  }
  if (key === " ") {
    return "Space";
  }
  if (key === "ArrowLeft") return "Left";
  if (key === "ArrowRight") return "Right";
  if (key === "ArrowUp") {
    return "Up";
  }
  if (key === "ArrowDown") {
    return "Down";
  }
  if (key.length === 1) {
    if (/[a-z]/i.test(key)) {
      return key.toUpperCase();
    }
    return key;
  }
  if (key === "Tab") {
    return "Tab";
  }
  return key;
}

export function keyboardEventToBinding(event: KeyboardEvent): string | null {
  // Record the physical key ("Cmd+Alt+P", not "Cmd+Alt+π"; "Ctrl+Shift+[", not
  // "Ctrl+Shift+{"), so recorded bindings read like the defaults and conflict
  // checks compare like with like. Letters keep the layout's own letter, so
  // AZERTY or Dvorak users record the key they pressed.
  const physical = chordPhysicalKey(event);
  const key = physical && !/^[a-z]$/i.test(event.key) ? physical : event.key;
  const keyPart = formatBindingKeyFromKeyboard(key);
  if (!keyPart) {
    return null;
  }

  const modifiers: string[] = [];
  if (isMacOs()) {
    if (event.metaKey) {
      modifiers.push("Cmd");
    }
    if (event.ctrlKey) {
      modifiers.push("Ctrl");
    }
  } else if (event.ctrlKey || event.metaKey) {
    modifiers.push("Ctrl");
  }
  if (event.shiftKey) {
    modifiers.push("Shift");
  }
  if (event.altKey) {
    modifiers.push("Alt");
  }

  if (modifiers.length === 0) {
    return null;
  }

  return [...modifiers, keyPart].join("+");
}

export function findKeymapConflict(
  definitions: CommandDefinition[],
  commandId: AppCommandId,
  binding: string,
  platform: "mac" | "windows",
): AppCommandId | null {
  const token = bindingToKeymapToken(binding, platform);
  if (!token) {
    return null;
  }
  const keymap = expandPlatformKeymaps(definitions, platform);
  const existing = keymap[token];
  if (!existing || existing === commandId) {
    return null;
  }
  return existing;
}

export function normalizeCommandBindingOverrides(
  value: unknown,
): CommandBindingOverrides {
  if (typeof value !== "object" || value === null) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const normalized: CommandBindingOverrides = {};
  for (const [commandId, binding] of Object.entries(record)) {
    if (typeof binding !== "object" || binding === null) {
      continue;
    }
    const partial = binding as Record<string, unknown>;
    const mac = typeof partial.mac === "string" ? partial.mac : undefined;
    const windows = typeof partial.windows === "string" ? partial.windows : undefined;
    if (!mac && !windows) {
      continue;
    }
    normalized[commandId as AppCommandId] = { mac, windows };
  }
  return normalized;
}

export function keymapTokenToDisplayBinding(token: string): string {
  const parts = token.split("+");
  const keyToken = parts[parts.length - 1] ?? "";
  const keyLabel = KEYMAP_TOKEN_TO_BINDING_KEY[keyToken] ?? keyToken.toUpperCase();
  const modifiers = parts.slice(0, -1).map((modifier) => {
    if (modifier === "Meta") {
      return "Cmd";
    }
    return modifier;
  });
  return [...modifiers, keyLabel].join("+");
}
