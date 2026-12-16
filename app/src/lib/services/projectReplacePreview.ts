/**
 * Replace preview for Find in Project: what each match turns into, which
 * edits a file gets, and a line diff of the file before and after, with the
 * replaced text marked inside each changed line.
 *
 * Pure — the caller supplies the file text (from disk or an open editor).
 */
import {
  buildReplaceAllChanges,
  compileQueryInternal,
  expandReplacement,
  type SearchQuery,
} from "../editor/searchQuery";
import { computeFileMatches, type ProjectSearchMatch, type ProjectSearchResult } from "./projectSearch";

/** One replacement: `[from, to)` of the old text becomes `insert`. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export type ReplaceDiffRowKind = "context" | "removed" | "added";

/** A run of text in a diff row; `changed` marks replaced / inserted text. */
export interface ReplaceDiffSegment {
  text: string;
  changed: boolean;
}

export interface ReplaceDiffRow {
  kind: ReplaceDiffRowKind;
  /** 1-based line in the current text (null for added rows). */
  oldLine: number | null;
  /** 1-based line after the replace (null for removed rows). */
  newLine: number | null;
  segments: ReplaceDiffSegment[];
}

export interface ReplaceDiffHunk {
  /** 1-based first line of the hunk in the current / replaced text. */
  oldStart: number;
  newStart: number;
  rows: ReplaceDiffRow[];
}

/** Everything the preview shows for one file. */
export interface FileReplacePlan {
  changes: TextChange[];
  /** Text after the replace. */
  newContent: string;
  hunks: ReplaceDiffHunk[];
  /** Some listed matches are no longer in the text (it changed since the search). */
  stale: boolean;
}

/** Unchanged lines shown around each change. */
export const REPLACE_DIFF_CONTEXT_LINES = 2;

/**
 * Matches the replace should touch in a result: every match in the file,
 * unless some were dismissed from the list, then only the listed ones.
 */
export function replaceScopeFor(result: ProjectSearchResult): ReadonlySet<number> | undefined {
  return result.partial ? new Set(result.matches.map((match) => match.from)) : undefined;
}

/** Sticky form of the last query's pattern: the list re-renders per keystroke. */
let stickyCache: { source: string; flags: string; pattern: RegExp | null } | null = null;

function stickyPattern(source: string, ignoreCase: boolean): RegExp | null {
  // Same flags the editor's cursor uses (`m`, `u`, optional `i`), plus `y`
  // so the match must start exactly where the listed one did.
  const flags = `myu${ignoreCase ? "i" : ""}`;
  if (stickyCache?.source !== source || stickyCache.flags !== flags) {
    let pattern: RegExp | null = null;
    try {
      pattern = new RegExp(source, flags);
    } catch {
      pattern = null;
    }
    stickyCache = { source, flags, pattern };
  }
  return stickyCache.pattern;
}

/**
 * The text a listed match turns into, for the inline preview. Regex
 * replacements are expanded against the match's own line, so capture groups
 * and `$&` read the same text the replace will. Null when the match cannot
 * be found again on that line (it spans lines, or only a cut of a very long
 * line was kept).
 */
export function replacementForMatch(
  query: SearchQuery,
  match: Pick<ProjectSearchMatch, "lineText" | "lineTextStart" | "column" | "length">,
): string | null {
  if (!query.regexp) {
    return query.replacement;
  }
  const compiled = compileQueryInternal(query);
  const pattern = compiled ? stickyPattern(compiled.source, compiled.ignoreCase) : null;
  const start = match.column - 1 - (match.lineTextStart ?? 0);
  if (!pattern || start < 0 || start > match.lineText.length) {
    return null;
  }
  pattern.lastIndex = start;
  const found = pattern.exec(match.lineText);
  if (!found || found[0].length !== match.length) {
    return null;
  }
  return expandReplacement(query.replacement, found, true);
}

/** Apply sorted, non-overlapping changes to a text. */
export function applyTextChanges(content: string, changes: readonly TextChange[]): string {
  if (changes.length === 0) {
    return content;
  }
  const pieces: string[] = [];
  let position = 0;
  for (const change of changes) {
    pieces.push(content.slice(position, change.from), change.insert);
    position = change.to;
  }
  pieces.push(content.slice(position));
  return pieces.join("");
}

/** Where an offset outside every changed range lands after the changes. */
export function mapOffsetThroughChanges(offset: number, changes: readonly TextChange[]): number {
  let delta = 0;
  for (const change of changes) {
    if (change.to > offset || (change.from === offset && change.to === offset)) {
      break;
    }
    delta += change.insert.length - (change.to - change.from);
  }
  return offset + delta;
}

/** Edits, result text and diff for replacing in one file. */
export function planFileReplace(
  content: string,
  query: SearchQuery,
  onlyAt?: ReadonlySet<number>,
  contextLines = REPLACE_DIFF_CONTEXT_LINES,
): FileReplacePlan {
  const { changes } = buildReplaceAllChanges(content, query, { onlyAt });
  const stale = onlyAt !== undefined && changes.length !== onlyAt.size;
  return {
    changes,
    newContent: applyTextChanges(content, changes),
    hunks: buildReplaceDiff(content, changes, contextLines),
    stale,
  };
}

/** Number of removed and added lines in a diff. */
export function countDiffLines(hunks: readonly ReplaceDiffHunk[]): { removed: number; added: number } {
  let removed = 0;
  let added = 0;
  for (const hunk of hunks) {
    for (const row of hunk.rows) {
      if (row.kind === "removed") removed += 1;
      else if (row.kind === "added") added += 1;
    }
  }
  return { removed, added };
}

interface ChangeBlock {
  /** 0-based first and last line touched, inclusive. */
  start: number;
  end: number;
  changes: TextChange[];
}

/** Split text into lines, marking the `[from, to)` ranges as changed. */
function markedLines(text: string, marks: readonly [number, number][]): ReplaceDiffSegment[][] {
  const out: ReplaceDiffSegment[][] = [];
  let markIndex = 0;
  let lineStart = 0;
  for (const line of text.split("\n")) {
    const lineEnd = lineStart + line.length;
    const segments: ReplaceDiffSegment[] = [];
    let cursor = lineStart;
    while (markIndex < marks.length && marks[markIndex]![1] <= lineStart && marks[markIndex]![0] < lineStart) {
      markIndex += 1;
    }
    for (let index = markIndex; index < marks.length; index += 1) {
      const [markFrom, markTo] = marks[index]!;
      if (markFrom > lineEnd) break;
      const from = Math.max(markFrom, lineStart);
      const to = Math.min(markTo, lineEnd);
      if (to <= from) continue;
      if (from > cursor) segments.push({ text: text.slice(cursor, from), changed: false });
      segments.push({ text: text.slice(from, to), changed: true });
      cursor = to;
    }
    if (cursor < lineEnd || segments.length === 0) {
      segments.push({ text: text.slice(cursor, lineEnd), changed: false });
    }
    out.push(segments);
    lineStart = lineEnd + 1;
  }
  return out;
}

/**
 * Line diff of a replace: changed lines as removed / added rows with the
 * replaced text marked, `contextLines` unchanged lines around them, and
 * nearby changes merged into one hunk. Changes that rewrite text with the
 * same text are left out.
 */
export function buildReplaceDiff(
  content: string,
  changes: readonly TextChange[],
  contextLines = REPLACE_DIFF_CONTEXT_LINES,
): ReplaceDiffHunk[] {
  const lines = content.split("\n");
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (position: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= position) low = mid;
      else high = mid - 1;
    }
    return low;
  };

  const blocks: ChangeBlock[] = [];
  for (const change of changes) {
    if (content.slice(change.from, change.to) === change.insert) {
      continue;
    }
    const start = lineAt(change.from);
    const end = lineAt(change.to);
    const last = blocks[blocks.length - 1];
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.changes.push(change);
    } else {
      blocks.push({ start, end, changes: [change] });
    }
  }
  if (blocks.length === 0) {
    return [];
  }

  // Blocks close enough to share their context lines form one hunk.
  const groups: ChangeBlock[][] = [];
  for (const block of blocks) {
    const group = groups[groups.length - 1];
    const previous = group?.[group.length - 1];
    if (group && previous && block.start - previous.end - 1 <= contextLines * 2) {
      group.push(block);
    } else {
      groups.push([block]);
    }
  }

  const contextRow = (index: number, lineDelta: number): ReplaceDiffRow => ({
    kind: "context",
    oldLine: index + 1,
    newLine: index + 1 + lineDelta,
    segments: [{ text: lines[index]!, changed: false }],
  });

  const hunks: ReplaceDiffHunk[] = [];
  let lineDelta = 0;
  for (const group of groups) {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const hunkStart = Math.max(0, first.start - contextLines);
    const hunkEnd = Math.min(lines.length - 1, last.end + contextLines);
    const hunk: ReplaceDiffHunk = { oldStart: hunkStart + 1, newStart: hunkStart + 1 + lineDelta, rows: [] };
    let line = hunkStart;
    for (const block of group) {
      for (; line < block.start; line += 1) {
        hunk.rows.push(contextRow(line, lineDelta));
      }
      const blockFrom = lineStarts[block.start]!;
      const blockTo = lineStarts[block.end]! + lines[block.end]!.length;
      const oldMarks: [number, number][] = [];
      const newMarks: [number, number][] = [];
      let newText = "";
      let position = blockFrom;
      for (const change of block.changes) {
        newText += content.slice(position, change.from);
        oldMarks.push([change.from - blockFrom, change.to - blockFrom]);
        newMarks.push([newText.length, newText.length + change.insert.length]);
        newText += change.insert;
        position = change.to;
      }
      newText += content.slice(position, blockTo);
      const removed = markedLines(content.slice(blockFrom, blockTo), oldMarks);
      const added = markedLines(newText, newMarks);
      removed.forEach((segments, index) => {
        hunk.rows.push({ kind: "removed", oldLine: block.start + 1 + index, newLine: null, segments });
      });
      added.forEach((segments, index) => {
        hunk.rows.push({ kind: "added", oldLine: null, newLine: block.start + 1 + lineDelta + index, segments });
      });
      lineDelta += added.length - removed.length;
      line = block.end + 1;
    }
    for (; line <= hunkEnd; line += 1) {
      hunk.rows.push(contextRow(line, lineDelta));
    }
    hunks.push(hunk);
  }
  return hunks;
}

/**
 * A file's result after some of its matches were replaced. The matches still
 * listed are read again from the new text (line numbers and previews move
 * with the edit); matches the replacement itself created are not added.
 * Null when nothing listed is left.
 */
export function updateResultAfterReplace(
  result: ProjectSearchResult,
  replacedFroms: ReadonlySet<number>,
  changes: readonly TextChange[],
  newContent: string,
  query: SearchQuery,
): ProjectSearchResult | null {
  const remaining = result.matches.filter((match) => !replacedFroms.has(match.from));
  if (remaining.length === 0) {
    return null;
  }
  const wanted = new Set(remaining.map((match) => mapOffsetThroughChanges(match.from, changes)));
  const all = computeFileMatches(newContent, query);
  const kept = all.filter((match) => wanted.has(match.from));
  if (kept.length === 0) {
    return null;
  }
  return {
    ...result,
    matches: kept,
    partial: result.partial || kept.length !== all.length,
  };
}
