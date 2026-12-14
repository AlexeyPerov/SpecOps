/**
 * Translate an editor (JavaScript, `u` flag) regex into the native search
 * engine's syntax so both engines find the same text, or return null when the
 * pattern needs a feature the native engine lacks (lookaround, back-
 * references, …) — the caller then searches with the JavaScript engine.
 *
 * Differences handled:
 * - `\d`, `\w`, `\b` (and negations) are ASCII-only in JavaScript but Unicode-
 *   aware natively; they are rewritten to ASCII forms.
 * - `\0` and `\u{…}` use different spellings.
 *
 * Expects a pattern that already compiles as a JavaScript `u`-flag RegExp.
 */

const ASCII_WORD = "0-9A-Za-z_";

export function jsRegexToNative(source: string): string | null {
  let out = "";
  let inClass = false;
  let index = 0;
  while (index < source.length) {
    const ch = source[index]!;
    if (ch === "\\") {
      const next = source[index + 1];
      if (next === undefined) {
        return null;
      }
      if (inClass) {
        if (next === "d") out += "0-9";
        else if (next === "w") out += ASCII_WORD;
        else if (next === "D" || next === "W") return null;
        else if (next === "b") out += "\\x08";
        else if (next === "0") out += "\\x00";
        else if (next === "c" || next === "k" || /[1-9]/.test(next)) return null;
        else if (next === "u" && source[index + 2] === "{") {
          const close = source.indexOf("}", index + 3);
          if (close < 0) return null;
          out += `\\x{${source.slice(index + 3, close)}}`;
          index = close + 1;
          continue;
        } else out += `\\${next}`;
        index += 2;
        continue;
      }
      if (next === "d") out += "[0-9]";
      else if (next === "D") out += "[^0-9]";
      else if (next === "w") out += `[${ASCII_WORD}]`;
      else if (next === "W") out += `[^${ASCII_WORD}]`;
      else if (next === "b") out += "(?-u:\\b)";
      else if (next === "B") out += "(?-u:\\B)";
      else if (next === "0") out += "\\x00";
      // Back-references, named back-references and control escapes.
      else if (next === "c" || next === "k" || /[1-9]/.test(next)) return null;
      else if (next === "u" && source[index + 2] === "{") {
        const close = source.indexOf("}", index + 3);
        if (close < 0) return null;
        out += `\\x{${source.slice(index + 3, close)}}`;
        index = close + 1;
        continue;
      } else out += `\\${next}`;
      index += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      out += ch;
      index += 1;
      continue;
    }
    if (ch === "[") {
      // `[]` matches nothing and `[^]` anything in JavaScript; the native
      // engine rejects both.
      if (source[index + 1] === "]" || (source[index + 1] === "^" && source[index + 2] === "]")) {
        return null;
      }
      inClass = true;
      out += ch;
      // A leading `^` and a literal `]` right after it stay part of the class.
      if (source[index + 1] === "^") {
        out += "^";
        index += 1;
      }
      index += 1;
      continue;
    }
    if (ch === "(" && source[index + 1] === "?") {
      const rest = source.slice(index + 2, index + 4);
      // Lookahead / lookbehind.
      if (rest.startsWith("=") || rest.startsWith("!") || rest === "<=" || rest === "<!") {
        return null;
      }
    }
    out += ch;
    index += 1;
  }
  return out;
}
