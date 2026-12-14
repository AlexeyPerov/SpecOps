/**
 * Path pattern matching for workspace search:
 *
 * - `.gitignore` / `.ignore` files (git's syntax: `#` comments, `!` negation,
 *   trailing `/` for directories, `/`-anchored patterns, `*`, `?`, `[…]`,
 *   `**`). Rules from a file apply below its folder; deeper files and later
 *   lines take precedence; an ignored folder is never descended, so nothing
 *   inside it can be re-included (as in git).
 * - "Files to include / exclude" fields of Find in Project: comma-separated
 *   globs with `{a,b}` alternatives. A pattern without a leading `./` or `/`
 *   matches at any depth (`*.ts`, `test`), `./src` is relative to the
 *   workspace root, and a folder pattern covers everything inside it.
 *
 * Paths are workspace-relative with forward slashes. Matching is
 * case-insensitive, like the default macOS and Windows file systems.
 *
 * Pure: no filesystem access.
 */

/** One compiled `.gitignore` line. */
export interface IgnoreRule {
  regex: RegExp;
  negated: boolean;
  /** Pattern ended with `/`: matches folders only. */
  dirOnly: boolean;
}

/** Rules of one ignore file and the folder they apply to. */
export interface IgnoreRuleSet {
  /** Workspace-relative folder of the ignore file ("" for the root). */
  base: string;
  rules: readonly IgnoreRule[];
}

/**
 * Escape a regex metacharacter. `/` is left alone: neither JavaScript's
 * RegExp constructor nor the native engine needs it escaped.
 */
function escapeRegexChar(ch: string): string {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * Translate a `[...]` class starting at `start` (the `[`). Returns the regex
 * class and the index after `]`, or null when the bracket is unterminated
 * (then it is a literal `[`).
 */
function translateCharClass(pattern: string, start: number): { source: string; end: number } | null {
  let index = start + 1;
  let negate = false;
  if (pattern[index] === "!" || pattern[index] === "^") {
    negate = true;
    index += 1;
  }
  let body = "";
  // A `]` right after `[` or `[!` is a literal member.
  if (pattern[index] === "]") {
    body += "\\]";
    index += 1;
  }
  while (index < pattern.length && pattern[index] !== "]") {
    const ch = pattern[index]!;
    if (ch === "\\" && index + 1 < pattern.length) {
      body += `\\${pattern[index + 1]}`;
      index += 2;
      continue;
    }
    body += ch === "[" ? `\\${ch}` : ch;
    index += 1;
  }
  if (index >= pattern.length) {
    return null;
  }
  return { source: `[${negate ? "^" : ""}${body}]`, end: index + 1 };
}

/**
 * Translate glob syntax to a regex source (no anchors). `**` handling:
 * `**\/` at the start or after `/` matches zero or more folders, a trailing
 * `/**` matches everything inside, and any other `**` acts like `*`.
 * With `braces`, `{a,b}` becomes an alternation (not nested).
 */
function globToRegexSource(pattern: string, braces: boolean): string {
  let source = "";
  let index = 0;
  let inBraces = false;
  while (index < pattern.length) {
    const ch = pattern[index]!;
    if (ch === "*") {
      if (pattern[index + 1] === "*") {
        const atSegmentStart = index === 0 || pattern[index - 1] === "/";
        const next = pattern[index + 2];
        if (atSegmentStart && next === "/") {
          source += "(?:.*/)?";
          index += 3;
          continue;
        }
        if (atSegmentStart && next === undefined) {
          source += ".*";
          index += 2;
          continue;
        }
        // Not a whole segment: behaves like `*`.
        source += "[^/]*";
        index += 2;
        continue;
      }
      source += "[^/]*";
      index += 1;
      continue;
    }
    if (ch === "?") {
      source += "[^/]";
      index += 1;
      continue;
    }
    if (ch === "[") {
      const cls = translateCharClass(pattern, index);
      if (cls) {
        source += cls.source;
        index = cls.end;
        continue;
      }
      source += "\\[";
      index += 1;
      continue;
    }
    if (ch === "\\" && index + 1 < pattern.length) {
      source += escapeRegexChar(pattern[index + 1]!);
      index += 2;
      continue;
    }
    if (braces && ch === "{" && !inBraces) {
      inBraces = true;
      source += "(?:";
      index += 1;
      continue;
    }
    if (braces && inBraces && ch === ",") {
      source += "|";
      index += 1;
      continue;
    }
    if (braces && inBraces && ch === "}") {
      inBraces = false;
      source += ")";
      index += 1;
      continue;
    }
    source += escapeRegexChar(ch);
    index += 1;
  }
  if (inBraces) {
    source += ")";
  }
  return source;
}

/** Trailing spaces are ignored unless escaped with a backslash. */
function trimTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " " && line[end - 2] !== "\\") {
    end -= 1;
  }
  return line.slice(0, end);
}

/** Compile one `.gitignore` line, or null for blanks, comments and no-ops. */
export function compileIgnoreLine(rawLine: string): IgnoreRule | null {
  let line = trimTrailingSpaces(rawLine.replace(/\r$/, ""));
  if (!line || line.startsWith("#")) {
    return null;
  }
  let negated = false;
  if (line.startsWith("!")) {
    negated = true;
    line = line.slice(1);
  } else if (line.startsWith("\\!") || line.startsWith("\\#")) {
    line = line.slice(1);
  }
  let dirOnly = false;
  if (line.endsWith("/")) {
    dirOnly = true;
    line = line.replace(/\/+$/, "");
  }
  if (!line) {
    return null;
  }
  // A slash at the start or in the middle anchors the pattern to the ignore
  // file's folder; otherwise it matches a name at any depth.
  const anchored = line.includes("/");
  line = line.replace(/^\/+/, "");
  if (!line) {
    return null;
  }
  const body = globToRegexSource(line, false);
  const prefix = anchored || line.startsWith("**/") ? "" : "(?:.*/)?";
  try {
    return { regex: new RegExp(`^${prefix}${body}$`, "i"), negated, dirOnly };
  } catch {
    return null;
  }
}

/** Compile the lines of a `.gitignore` / `.ignore` file. */
export function parseIgnoreFile(content: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const line of content.replace(/^﻿/, "").split("\n")) {
    const rule = compileIgnoreLine(line);
    if (rule) {
      rules.push(rule);
    }
  }
  return rules;
}

/**
 * Whether `relPath` itself is ignored by the rule sets (outermost first). Its
 * parent folders are assumed not ignored — traversal never enters ignored
 * folders; use {@link isPathOrParentIgnored} for an arbitrary path.
 */
export function isIgnoredEntry(
  ruleSets: readonly IgnoreRuleSet[],
  relPath: string,
  isDirectory: boolean,
): boolean {
  let ignored = false;
  for (const set of ruleSets) {
    let subPath: string;
    if (!set.base) {
      subPath = relPath;
    } else if (relPath.toLowerCase().startsWith(`${set.base.toLowerCase()}/`)) {
      subPath = relPath.slice(set.base.length + 1);
    } else {
      continue;
    }
    for (const rule of set.rules) {
      if (rule.dirOnly && !isDirectory) {
        continue;
      }
      if (rule.negated === ignored && rule.regex.test(subPath)) {
        ignored = !rule.negated;
      }
    }
  }
  return ignored;
}

/** Whether `relPath` (a file) or any folder above it is ignored. */
export function isPathOrParentIgnored(
  ruleSets: readonly IgnoreRuleSet[],
  relPath: string,
): boolean {
  const segments = relPath.split("/").filter(Boolean);
  let prefix = "";
  for (let index = 0; index < segments.length; index += 1) {
    prefix = prefix ? `${prefix}/${segments[index]}` : segments[index]!;
    const isLast = index === segments.length - 1;
    if (isIgnoredEntry(ruleSets, prefix, !isLast)) {
      return true;
    }
  }
  return false;
}

/** Split a comma-separated pattern list, keeping commas inside `{…}`. */
export function splitGlobList(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "{") depth += 1;
    if (ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * Regex sources (no flags; match case-insensitively) for a "files to include
 * / exclude" field. The syntax is shared by JavaScript and the native search
 * engine, which applies the same "path or a parent folder" rule.
 */
export function compileSearchGlobSources(input: string): string[] {
  const sources: string[] = [];
  for (let pattern of splitGlobList(input)) {
    pattern = pattern.replace(/\\/g, "/").replace(/\/+$/, "");
    let anchored = false;
    if (pattern.startsWith("./")) {
      anchored = true;
      pattern = pattern.slice(2);
    } else if (pattern.startsWith("/")) {
      anchored = true;
      pattern = pattern.replace(/^\/+/, "");
    }
    if (!pattern) {
      continue;
    }
    const body = globToRegexSource(pattern, true);
    const prefix = anchored || pattern.startsWith("**/") ? "" : "(?:.*/)?";
    const source = `^${prefix}${body}$`;
    try {
      void new RegExp(source, "i");
      sources.push(source);
    } catch {
      // An unusable pattern matches nothing rather than breaking the search.
    }
  }
  return sources;
}

/**
 * Compile a "files to include / exclude" field into a predicate over
 * workspace-relative paths, or null when the field is empty. A path matches
 * when it, or one of its parent folders, matches any pattern.
 */
export function compileSearchGlobs(input: string): ((relPath: string) => boolean) | null {
  const regexes = compileSearchGlobSources(input).map((source) => new RegExp(source, "i"));
  if (regexes.length === 0) {
    return null;
  }
  return (relPath: string) => {
    let candidate = relPath;
    for (;;) {
      if (regexes.some((regex) => regex.test(candidate))) {
        return true;
      }
      const slash = candidate.lastIndexOf("/");
      if (slash < 0) {
        return false;
      }
      candidate = candidate.slice(0, slash);
    }
  };
}
