import { Text } from "@codemirror/state";
import { collectOpenableFolderFiles } from "./folderOpenableFiles";
import { readTextFile, stat } from "@tauri-apps/plugin-fs";
import { isKnownBinaryPath } from "./fileContentKind";
import { mapWithConcurrency } from "./mapWithConcurrency";
import {
  compileQueryInternal,
  findAllRangesInText,
  validateSearchQuery,
  type SearchQuery,
} from "../editor/searchQuery";

/**
 * Whole-string pre-check for literal queries, compiled once per query object.
 * Most scanned files have no match, and splitting each into a `Text` tree
 * first cost a full copy per file. Uses the same source and flags as the
 * editor's `RegExpCursor` (`m`, `u`, optional `i`); a literal pattern cannot
 * match differently across lines, so a miss here means no match there.
 * Regex queries skip the pre-check: their multi-line semantics differ.
 */
const literalPrecheckByQuery = new WeakMap<SearchQuery, RegExp | null>();

function literalPrecheck(query: SearchQuery): RegExp | null {
  if (query.regexp) {
    return null;
  }
  if (literalPrecheckByQuery.has(query)) {
    return literalPrecheckByQuery.get(query) ?? null;
  }
  const compiled = compileQueryInternal(query);
  let pattern: RegExp | null = null;
  try {
    pattern = compiled ? new RegExp(compiled.source, `mu${compiled.ignoreCase ? "i" : ""}`) : null;
  } catch {
    pattern = null;
  }
  literalPrecheckByQuery.set(query, pattern);
  return pattern;
}

/**
 * Per-file size cap (H28). The openable-file catalog admits any file without a
 * dot in its basename, so one multi-hundred-MB extensionless file would
 * otherwise be pulled fully through IPC and can OOM the webview. Checked via
 * `stat` before reading.
 */
export const MAX_SEARCH_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Total match cap (H28). Results are rendered unvirtualized; an
 * over-productive query (e.g. searching for `e`) should stop early instead of
 * building an unbounded result set.
 */
export const MAX_SEARCH_TOTAL_MATCHES = 10_000;

/**
 * P03-08-30: in-flight file concurrency for the project scan. Previously the
 * loop awaited `stat` + `readTextFile` per file sequentially — 10k sequential
 * IPC round-trips for a 5k-file workspace. A bounded fan-out (12) overlaps the
 * IPC waits without flooding the bridge or exceeding the per-file size cap.
 */
const PROJECT_SEARCH_CONCURRENCY = 12;

/** A disconnected filesystem must not leave all scan workers waiting forever. */
async function withFileTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("File read timed out")), 10_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** A single match inside a file. */
export interface ProjectSearchMatch {
  /** 1-based line number. */
  line: number;
  /** 1-based column (character offset within the line). */
  column: number;
  /** The text of the line containing the match (trimmed of trailing newline). */
  lineText: string;
  /**
   * UTF-16 offset of `lineText` within its line, when only a window of a very
   * long line was kept (native search). Absent / 0: `lineText` is the whole line.
   */
  lineTextStart?: number;
  /** Character offset (0-based) of the match start within the whole document. */
  from: number;
  /** Character offset (0-based) of the match end within the whole document. */
  to: number;
  /** Length of the matched text (`to - from`). */
  length: number;
}

/** All matches within one file. */
export interface ProjectSearchResult {
  /** Absolute path of the file. */
  path: string;
  matches: ProjectSearchMatch[];
  /** Matches come from an open editor with unsaved changes, not the file on disk. */
  unsaved?: boolean;
  /**
   * Some matches were dismissed from the list (or more were found than are
   * listed): a replace then touches only the listed matches.
   */
  partial?: boolean;
}

export interface SearchInProjectOptions {
  /** Invoked once per file as it is scanned; return false to abort early. */
  onProgress?: (path: string) => boolean;
  /**
   * Invoked as soon as a file produces matches, so callers can show results
   * while the scan continues. Files arrive in completion order.
   */
  onFileResult?: (result: ProjectSearchResult) => void;
  isCancelled?: () => boolean;
  /**
   * Precomputed openable-file list (e.g. workspace catalog snapshot).
   * When provided, skips a duplicate workspace walk.
   */
  files?: readonly string[];
}

/**
 * Result of a project search: either the matched results, or a structured
 * error when the query itself is invalid (e.g. bad regex).
 */
export type ProjectSearchOutcome =
  | {
      ok: true;
      results: ProjectSearchResult[];
      /** True when the search stopped early at {@link MAX_SEARCH_TOTAL_MATCHES}. */
      truncated?: boolean;
      /** Number of files whose contents were actually read and scanned. */
      scannedFiles: number;
      /** Files skipped because `stat` or `readTextFile` failed (permissions, gone…). */
      unreadableFiles: number;
      skippedLarge?: number;
      skippedUnreadable?: number;
      /** Files skipped as binary (by extension or NUL bytes); not an error. */
      skippedBinary?: number;
    }
  | { ok: false; reason: string };

/**
 * Compute line/column/preview for each match in a document string. Pure — no
 * filesystem access — so it can be unit-tested and reused for preview/replace.
 * Uses the unified query model so project and editor search agree on semantics.
 */
export function computeFileMatches(
  content: string,
  query: SearchQuery,
  limit = MAX_SEARCH_TOTAL_MATCHES,
): ProjectSearchMatch[] {
  if (!query.text) {
    return [];
  }
  const precheck = literalPrecheck(query);
  if (precheck && !precheck.test(content)) {
    return [];
  }
  // One split → Text tree; RegExpCursor + lineAt reuse that structure (no second
  // full-document char scan for line starts/ends).
  const text = Text.of(content.split("\n"));
  const offsets = findAllRangesInText(text, query, undefined, limit);
  if (offsets.length === 0) {
    return [];
  }

  const matches: ProjectSearchMatch[] = [];
  for (const offset of offsets) {
    const line = text.lineAt(offset.from);
    matches.push({
      line: line.number,
      column: offset.from - line.from + 1,
      lineText: line.text,
      from: offset.from,
      to: offset.to,
      length: offset.to - offset.from,
    });
  }
  return matches;
}

/** Stable result order: by path, case-insensitively, as a file tree lists it. */
export function compareSearchResultPaths(a: { path: string }, b: { path: string }): number {
  return a.path.localeCompare(b.path, undefined, { sensitivity: "base", numeric: true })
    || a.path.localeCompare(b.path);
}

/** Total match count across all results. */
export function totalMatchCount(results: readonly ProjectSearchResult[]): number {
  let total = 0;
  for (const result of results) {
    total += result.matches.length;
  }
  return total;
}

/**
 * Search openable workspace files. Prefers a catalog snapshot via `options.files`
 * to avoid a duplicate tree walk; falls back to a one-shot enumeration.
 *
 * The query is validated before traversal; an invalid query returns
 * `{ ok: false, reason }` without touching any file. Per-file read errors are
 * isolated (the file is skipped).
 */
export async function searchInProject(
  workspaceRoot: string,
  query: SearchQuery,
  options: SearchInProjectOptions = {},
): Promise<ProjectSearchOutcome> {
  const validation = validateSearchQuery(query);
  if (!validation.ok) {
    return { ok: false, reason: validation.reason };
  }
  const files =
    options.files !== undefined
      ? options.files
      : await collectOpenableFolderFiles(workspaceRoot);

  // Shared mutable scan state. JS is single-threaded, so the counters are
  // updated atomically between awaits — no locking needed. `aborted` lets a
  // worker that observed the onProgress bail or the match cap signal the other
  // workers to short-circuit without each re-checking the whole file set.
  const results: ProjectSearchResult[] = [];
  let totalMatches = 0;
  let truncated = false;
  let aborted = false;
  let scannedFiles = 0;
  let skippedLarge = 0;
  let skippedUnreadable = 0;
  let skippedBinary = 0;

  await mapWithConcurrency(files, PROJECT_SEARCH_CONCURRENCY, async (path) => {
    if (aborted || options.isCancelled?.()) {
      return;
    }
    if (options.onProgress?.(path) === false) {
      aborted = true;
      return;
    }
    // Images/PDFs are "openable" (they render in a preview pane) but are not
    // text; decoding them, or archives/media, just produces garbage matches.
    if (isKnownBinaryPath(path)) {
      skippedBinary += 1;
      return;
    }
    try {
      const info = await withFileTimeout(stat(path));
      if (!info.isFile) {
        skippedUnreadable += 1;
        return;
      }
      if (Number(info.size) > MAX_SEARCH_FILE_BYTES) {
        skippedLarge += 1;
        return;
      }
    } catch {
      skippedUnreadable += 1;
      return;
    }
    if (aborted || options.isCancelled?.()) {
      return;
    }
    let content: string;
    try {
      content = await withFileTimeout(readTextFile(path));
    } catch {
      skippedUnreadable += 1;
      return;
    }
    if (aborted || options.isCancelled?.()) {
      return;
    }
    // Match the editor's LF/BOM normalization and avoid binary previews.
    if (content.includes("\0")) {
      skippedBinary += 1;
      return;
    }
    scannedFiles += 1;
    content = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const matches = computeFileMatches(content, query, MAX_SEARCH_TOTAL_MATCHES - totalMatches);
    if (matches.length === 0) {
      return;
    }
    const remaining = MAX_SEARCH_TOTAL_MATCHES - totalMatches;
    if (remaining <= 0) {
      truncated = true;
      aborted = true;
      return;
    }
    if (matches.length >= remaining) {
      // Synchronous claim of the remaining budget before another worker can
      // read `totalMatches` — this is the only section where ordering matters,
      // and it contains no await.
      const result = { path, matches: matches.slice(0, remaining) };
      results.push(result);
      totalMatches += remaining;
      truncated = true;
      aborted = true;
      options.onFileResult?.(result);
      return;
    }
    const result = { path, matches };
    results.push(result);
    totalMatches += matches.length;
    options.onFileResult?.(result);
  });
  results.sort(compareSearchResultPaths);
  return {
    ok: true,
    results,
    truncated,
    scannedFiles,
    unreadableFiles: skippedUnreadable,
    skippedLarge,
    skippedUnreadable,
    skippedBinary,
  };
}
