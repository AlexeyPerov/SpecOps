/**
 * Unified search query model shared by in-file (editor) and project-wide search.
 *
 * Pure TypeScript — no Svelte/UI, no EditorView. The matching engine uses
 * `@codemirror/search`'s `RegExpCursor` (which correctly handles zero-length
 * matches and line-by-line regex semantics) for both literal and regex queries.
 *
 * Semantics:
 * - Literal mode: query text is regex-escaped; replacement is inserted verbatim.
 * - Regex mode: query text is a raw pattern; replacement supports `$1`, `$<name>`,
 *   `$$`, and `$&` capture expansion.
 * - Whole-word accepts a match only when it is not glued to a neighbouring word
 *   character on a side where the match itself starts/ends with a word
 *   character. Word characters are Unicode letters, digits, marks and `_`, so
 *   Cyrillic and other non-ASCII words work, and queries such as `foo(` or
 *   `@Input` still match as whole words.
 * - Case-insensitive uses the RegExp `i` flag.
 * - In-selection (editor find only) limits matches to the find scope the
 *   editor holds; other searches ignore it.
 */

import { Text } from "@codemirror/state";
import { RegExpCursor } from "@codemirror/search";

/** Immutable search-and-replace query. */
export interface SearchQuery {
  readonly text: string;
  readonly replacement: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regexp: boolean;
  /**
   * Editor find only: search just the find scope (the selection captured when
   * the option was turned on; see `searchScope.ts`). Project search and the
   * rendered preview ignore it.
   */
  readonly inSelection?: boolean;
}

/** Structured validation result. Invalid regex cannot dispatch search/replace. */
export type SearchQueryValidation =
  | { ok: true }
  | { ok: false; reason: string };

/** A matched character range (0-based offsets within the document). */
export interface MatchRange {
  from: number;
  to: number;
}

/** Match filter accepted by `RegExpCursor` (`options.test`). */
type MatchTest = (from: number, to: number, match: RegExpExecArray) => boolean;

/**
 * Internal representation: compiled regex source + flags, ready for
 * `RegExpCursor`. Both literal and regex queries compile to this form so the
 * matching engine is unified. Whole-word matching is a post-match `test`
 * rather than `\b` assertions: JavaScript `\b` only knows ASCII word
 * characters, so `\bслово\b` never matched, and a query ending in a
 * punctuation character (`foo(`) demanded a word character after it.
 */
interface CompiledQuery {
  source: string;
  ignoreCase: boolean;
  test?: MatchTest;
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}_]/u;

function codePointBefore(text: string, index: number): string {
  if (index <= 0) return "";
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index);
  }
  return text.slice(index - 1, index);
}

function codePointAt(text: string, index: number): string {
  if (index >= text.length) return "";
  const point = text.codePointAt(index);
  return point === undefined ? "" : String.fromCodePoint(point);
}

function isWordChar(char: string): boolean {
  return char.length > 0 && WORD_CHAR.test(char);
}

/**
 * Whole-word filter: a side of the match needs a boundary only when the match
 * starts (or ends) with a word character there. `match.input` is the line (or
 * flattened chunk) the cursor matched against, so neighbouring characters are
 * read from it directly.
 */
const wholeWordTest: MatchTest = (_from, _to, match) => {
  const text = match.input;
  const start = match.index;
  const end = start + match[0].length;
  if (start === end) return false;
  const startsWithWord = isWordChar(codePointAt(text, start));
  const endsWithWord = isWordChar(codePointBefore(text, end));
  if (startsWithWord && isWordChar(codePointBefore(text, start))) return false;
  if (endsWithWord && isWordChar(codePointAt(text, end))) return false;
  return true;
};

/** Build a `RegExpCursor` for a compiled query over `[from, to)`. */
export function createQueryCursor(
  text: Text,
  compiled: CompiledQuery,
  from?: number,
  to?: number,
): RegExpCursor {
  return new RegExpCursor(
    text,
    compiled.source,
    { ignoreCase: compiled.ignoreCase, test: compiled.test },
    from,
    to,
  );
}

/** Escape a literal string for safe embedding inside a RegExp pattern. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Escape text so it matches literally as a regex-mode query (used when the
 * find field is seeded from a selection while regex mode is on).
 */
export function escapeRegexForSearch(value: string): string {
  return escapeRegex(value);
}

/**
 * Compile the query into a regex pattern source, case flag and optional
 * whole-word filter. Literal text is escaped. Returns `null` only when the
 * pattern source is empty.
 */
function compileQuery(query: SearchQuery): CompiledQuery | null {
  if (!query.text) {
    return null;
  }
  const source = query.regexp ? query.text : escapeRegex(query.text);
  return {
    source,
    ignoreCase: !query.caseSensitive,
    test: query.wholeWord ? wholeWordTest : undefined,
  };
}

/**
 * Exposed compiled form for sibling editor ops that need to drive
 * `RegExpCursor` directly (e.g. find-next/find-previous with wrap).
 */
export function compileQueryInternal(query: SearchQuery): CompiledQuery | null {
  return compileQuery(query);
}

/** True when the query has no search text. */
export function isQueryBlank(query: SearchQuery): boolean {
  return !query.text;
}

/**
 * Validate the query. A blank query is invalid. In regex mode the raw pattern
 * is compiled to detect syntax errors; the error message surfaces to the UI.
 */
export function validateSearchQuery(query: SearchQuery): SearchQueryValidation {
  if (!query.text) {
    return { ok: false, reason: "Search query is empty." };
  }
  if (query.regexp) {
    try {
      const compiled = compileQuery(query)!;
      void new RegExp(compiled.source, `mu${compiled.ignoreCase ? "i" : ""}`);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : "Invalid regular expression.";
      return { ok: false, reason };
    }
  }
  return { ok: true };
}

/** Convenient factory for callers that build queries from partial params. */
export function createSearchQuery(params: {
  text: string;
  replacement?: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regexp?: boolean;
  inSelection?: boolean;
}): SearchQuery {
  return {
    text: params.text,
    replacement: params.replacement ?? "",
    caseSensitive: params.caseSensitive ?? false,
    wholeWord: params.wholeWord ?? false,
    regexp: params.regexp ?? false,
    ...(params.inSelection ? { inSelection: true } : {}),
  };
}

/**
 * Find every match range in a CodeMirror `Text` (e.g. `view.state.doc`).
 * Uses `RegExpCursor` which iterates line-by-line and correctly skips
 * zero-length matches to avoid infinite loops.
 */
export function findAllRangesInText(
  text: Text,
  query: SearchQuery,
  /**
   * Restrict the scan to a document slice. Used by viewport-scoped consumers such as
   * the search-highlight decorations, which only need matches the user can see —
   * scanning the whole document there costs a full `RegExpCursor` sweep per update.
   */
  range?: { from: number; to: number },
  limit = Infinity,
): MatchRange[] {
  const compiled = compileQuery(query);
  if (!compiled) {
    return [];
  }
  const from = Math.max(0, range?.from ?? 0);
  const to = Math.min(text.length, range?.to ?? text.length);
  if (from >= to) {
    return [];
  }
  const ranges: MatchRange[] = [];
  try {
    const cursor = createQueryCursor(text, compiled, from, to);
    while (ranges.length < limit && !cursor.next().done) {
      ranges.push({ from: cursor.value.from, to: cursor.value.to });
    }
  } catch {
    return [];
  }
  return ranges;
}

/**
 * Find every match inside the given ranges (sorted, non-overlapping), in
 * document order. Each range is searched as if its text were the whole
 * document, so a match never runs past a range edge.
 */
export function findAllRangesInScope(
  text: Text,
  query: SearchQuery,
  scope: readonly MatchRange[],
  limit = Infinity,
): MatchRange[] {
  const ranges: MatchRange[] = [];
  for (const range of scope) {
    if (ranges.length >= limit) break;
    ranges.push(...findAllRangesInText(text, query, range, limit - ranges.length));
  }
  return ranges;
}

/**
 * Find every match range in a plain string. The string is wrapped as a
 * CodeMirror `Text` so the same `RegExpCursor` engine is reused. Offsets in
 * the returned ranges are 0-based character offsets within `source`.
 */
export function findAllRangesInString(source: string, query: SearchQuery): MatchRange[] {
  return findAllRangesInText(Text.of(source.split("\n")), query);
}

/**
 * Expand a replacement string using JS capture-group syntax.
 *
 * Supported tokens (regex mode only):
 * - `$$` → literal `$`
 * - `$&` → full match
 * - `$1`…`$9` → numbered capture group
 * - `$<name>` → named capture group
 *
 * For literal mode the replacement is returned verbatim.
 */
export function expandReplacement(
  replacement: string,
  match: RegExpExecArray | null,
  regexp: boolean,
): string {
  if (!regexp || !match) {
    return replacement;
  }
  let result = "";
  let i = 0;
  while (i < replacement.length) {
    const ch = replacement[i];
    if (ch !== "$" || i + 1 >= replacement.length) {
      result += ch;
      i += 1;
      continue;
    }
    const next = replacement[i + 1];
    if (next === "$") {
      result += "$";
      i += 2;
    } else if (next === "&") {
      result += match[0];
      i += 2;
    } else if (next >= "1" && next <= "9") {
      const groupIndex = Number(next);
      const groupValue = match[groupIndex];
      result += groupValue ?? "";
      i += 2;
    } else if (next === "<") {
      const close = replacement.indexOf(">", i + 2);
      if (close !== -1) {
        const name = replacement.slice(i + 2, close);
        result += match.groups?.[name] ?? "";
        i = close + 1;
      } else {
        result += "$";
        i += 1;
      }
    } else {
      result += "$";
      i += 1;
    }
  }
  return result;
}

/**
 * Limit a replace to some of the matches. `onlyAt` names matches by their
 * start offset; `within` keeps the matches inside those ranges (sorted,
 * non-overlapping), each searched on its own. Any other match is left as it
 * is.
 */
export interface ReplaceScope {
  readonly onlyAt?: ReadonlySet<number>;
  readonly within?: readonly MatchRange[];
}

/** One cursor per scope range, or a single cursor over the whole text. */
function scopedCursors(text: Text, compiled: CompiledQuery, scope?: ReplaceScope): RegExpCursor[] {
  if (!scope?.within) {
    return [createQueryCursor(text, compiled)];
  }
  return scope.within
    .filter((range) => range.from < range.to)
    .map((range) => createQueryCursor(text, compiled, range.from, Math.min(range.to, text.length)));
}

/**
 * Replace every match in `source` with the query's replacement (or only the
 * matches `scope` names). Returns the new text and the number of replacements
 * made.
 *
 * Zero-length matches insert the replacement without consuming source text;
 * `RegExpCursor` ensures the position always advances so no infinite loop
 * occurs.
 */
export function replaceAllInString(
  source: string,
  query: SearchQuery,
  scope?: ReplaceScope,
): { text: string; count: number } {
  const compiled = compileQuery(query);
  if (!compiled) {
    return { text: source, count: 0 };
  }
  const text = Text.of(source.split("\n"));
  const pieces: string[] = [];
  let writePos = 0;
  let count = 0;
  try {
    for (const cursor of scopedCursors(text, compiled, scope)) {
      while (!cursor.next().done) {
        const { from, to, match } = cursor.value;
        if (scope?.onlyAt && !scope.onlyAt.has(from)) {
          continue;
        }
        if (from > writePos) {
          pieces.push(source.slice(writePos, from));
        }
        if (query.regexp) {
          pieces.push(expandReplacement(query.replacement, match, true));
        } else {
          pieces.push(query.replacement);
        }
        count += 1;
        // For zero-length matches (from === to) writePos stays put so the
        // character at that offset is preserved in the output.
        writePos = to;
      }
    }
  } catch {
    return { text: source, count: 0 };
  }
  if (count === 0) {
    return { text: source, count: 0 };
  }
  if (writePos < source.length) {
    pieces.push(source.slice(writePos));
  }
  return { text: pieces.join(""), count };
}

/**
 * Build CodeMirror change specs for an in-editor replace-all so it dispatches
 * as a single undoable transaction. Each entry is `{ from, to, insert }`.
 * `scope` keeps only the matches it names or holds.
 *
 * Accepts a CodeMirror {@link Text} (preferred in the editor — no
 * `doc.toString()` + re-split) or a plain string (project / string callers).
 */
export function buildReplaceAllChanges(
  source: string | Text,
  query: SearchQuery,
  scope?: ReplaceScope,
): { changes: { from: number; to: number; insert: string }[]; count: number } {
  const compiled = compileQuery(query);
  if (!compiled) {
    return { changes: [], count: 0 };
  }
  const text = typeof source === "string" ? Text.of(source.split("\n")) : source;
  const changes: { from: number; to: number; insert: string }[] = [];
  let count = 0;
  try {
    for (const cursor of scopedCursors(text, compiled, scope)) {
      while (!cursor.next().done) {
        const { from, to, match } = cursor.value;
        if (scope?.onlyAt && !scope.onlyAt.has(from)) {
          continue;
        }
        const insert = query.regexp
          ? expandReplacement(query.replacement, match, true)
          : query.replacement;
        changes.push({ from, to, insert });
        count += 1;
      }
    }
  } catch {
    return { changes: [], count: 0 };
  }
  return { changes, count };
}

/**
 * Count matches without producing replacement text. Used for pre-flight
 * confirmation dialogs.
 */
export function countMatches(source: string, query: SearchQuery): number {
  return findAllRangesInString(source, query).length;
}
