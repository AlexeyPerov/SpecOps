/**
 * Pure fuzzy ranking for searchable pickers (quick-open, command palette).
 * No UI markup — returns scores, match ranges, and bounded ordered results.
 *
 * Matching model:
 * - The query is split on whitespace; every token must match the candidate's
 *   primary text, its basename, or one of its alt texts (in any order).
 * - Each token is aligned against a text with several cheap strategies — the
 *   best contiguous substring, the shortest window ending at the earliest
 *   possible end (forward then backward pass), and a word-boundary-first walk —
 *   and the best-scoring alignment wins. A plain left-to-right greedy walk
 *   picks the first occurrence of every character, so "panel" against
 *   "ProjectSearchPanel" used to align to p…a(rch)…n…e…l instead of "Panel".
 * - `recentScore` only breaks ties; `boost` is a small additive bonus. Neither
 *   can lift a poor match above a clearly better one.
 */

export interface FuzzyMatchRange {
  /** Inclusive start index in the matched text. */
  start: number;
  /** Exclusive end index in the matched text. */
  end: number;
}

export interface FuzzyCandidate<T> {
  item: T;
  /** Primary label / basename used for highlight ranges. */
  text: string;
  /** Extra searchable strings (path, aliases); lower weight than `text`. */
  altTexts?: readonly string[];
  /**
   * Caller-supplied tie-break: when two candidates score the same, the higher
   * `recentScore` wins. It is never added to the score.
   */
  recentScore?: number;
  /**
   * Small additive score bonus (keep it well below ~40, the bonus a prefix
   * match earns) for nudging otherwise comparable matches, e.g. open files.
   */
  boost?: number;
}

export interface FuzzyMatch<T> {
  item: T;
  score: number;
  /** Match ranges against the primary `text` (empty when query is empty). */
  ranges: readonly FuzzyMatchRange[];
}

export interface FuzzyRankOptions {
  /** Maximum results to return. Default: unbounded. */
  limit?: number;
}

/** Alt-text matches count for less than primary-text matches. */
const ALT_TEXT_WEIGHT = 0.75;
/** Primary texts that look like paths prefer hits in their final segment. */
const BASENAME_BONUS = 25;
/** Substring occurrences considered per text (later ones rarely score higher). */
const MAX_SUBSTRING_OCCURRENCES = 4;

const CharClass = { Separator: 0, Lower: 1, Upper: 2, Digit: 3 } as const;
type CharClass = (typeof CharClass)[keyof typeof CharClass];

function charClass(ch: string | undefined): CharClass {
  if (ch === undefined) {
    return CharClass.Separator;
  }
  if (ch >= "a" && ch <= "z") return CharClass.Lower;
  if (ch >= "A" && ch <= "Z") return CharClass.Upper;
  if (ch >= "0" && ch <= "9") return CharClass.Digit;
  if (ch.charCodeAt(0) < 128) return CharClass.Separator;
  // Non-ASCII: cased letters keep camel-case semantics; caseless letters and
  // numbers (CJK, other scripts) count as word characters, not separators.
  const lower = ch.toLowerCase();
  const upper = ch.toUpperCase();
  if (lower !== upper) {
    return ch === lower ? CharClass.Lower : CharClass.Upper;
  }
  return /[\p{L}\p{N}]/u.test(ch) ? CharClass.Lower : CharClass.Separator;
}

/** True when `text[index]` starts a word (start, after a separator, camelCase hump, letter/digit switch). */
function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) {
    return true;
  }
  const cur = charClass(text[index]);
  if (cur === CharClass.Separator) {
    return false;
  }
  const prev = charClass(text[index - 1]);
  if (prev === CharClass.Separator) {
    return true;
  }
  if (prev === CharClass.Lower && cur === CharClass.Upper) {
    return true;
  }
  return (prev === CharClass.Digit) !== (cur === CharClass.Digit);
}

function basenameOf(pathLike: string): string {
  const normalized = pathLike.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

/**
 * Lowercase without shifting indices. `toLowerCase` may change the length for
 * a few characters (e.g. "İ"), which would misalign highlight ranges; fall back
 * to a per-character fold in that rare case.
 */
function lowerPreservingIndices(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) {
    return lower;
  }
  let out = "";
  for (const ch of text) {
    const folded = ch.toLowerCase();
    out += folded.length === ch.length ? folded : ch;
  }
  return out;
}

/** A searchable text with its index-aligned lowercase form. */
interface PreparedText {
  text: string;
  lower: string;
}

function prepare(text: string): PreparedText {
  return { text, lower: lowerPreservingIndices(text) };
}

/** Score one alignment (`positions` ascending, one per needle character). */
function scorePositions(
  target: PreparedText,
  needle: string,
  positions: readonly number[],
): number {
  const { text, lower } = target;
  let score = 0;
  let run = 0;
  for (let k = 0; k < positions.length; k += 1) {
    const pos = positions[k]!;
    let charScore = 1;
    if (k > 0 && pos === positions[k - 1]! + 1) {
      run += 1;
      charScore += 8 + run;
    } else {
      run = 1;
      if (k > 0) {
        // Gaps cost a little; long gaps cost no more than a short one.
        charScore -= Math.min(pos - positions[k - 1]! - 1, 6);
      }
    }
    if (pos === 0) {
      charScore += 12;
    } else if (isWordBoundary(text, pos)) {
      charScore += 10;
    }
    score += charScore;
  }

  const first = positions[0] ?? 0;
  const last = positions[positions.length - 1] ?? first;
  // Matches that start early in the text read as more relevant.
  score += Math.max(0, 8 - Math.min(first, 8));

  if (lower === needle) {
    score += 100;
  } else if (lower.startsWith(needle)) {
    score += 40;
    // "readme" against "README.md": the name without its extension matches.
    if (text[needle.length] === ".") {
      score += 30;
    }
  }

  const span = last - first + 1;
  if (span > 0) {
    score += Math.round((needle.length / span) * 20);
  }
  return score;
}

interface Alignment {
  score: number;
  positions: number[];
}

function consider(best: Alignment | null, target: PreparedText, needle: string, positions: number[]): Alignment {
  const score = scorePositions(target, needle, positions);
  return !best || score > best.score ? { score, positions } : best;
}

/**
 * Align `needle` (already lowercase, non-empty) inside `target`. Returns the
 * best-scoring alignment or null when the characters do not all occur in order.
 */
function alignNeedle(target: PreparedText, needle: string): Alignment | null {
  const { lower, text } = target;
  const m = needle.length;
  if (m === 0) {
    return { score: 0, positions: [] };
  }
  if (m > lower.length) {
    return null;
  }

  // 1. Forward greedy: cheapest in-order check, and the earliest possible end.
  const forward = new Array<number>(m);
  let hi = 0;
  for (let k = 0; k < m; k += 1) {
    const found = lower.indexOf(needle[k]!, hi);
    if (found < 0) {
      return null;
    }
    forward[k] = found;
    hi = found + 1;
  }
  let best = consider(null, target, needle, forward);

  // 2. Backward from that end: the shortest window that ends there. This is
  //    what turns p…a…n…e…l into the contiguous "Panel".
  const backward = new Array<number>(m);
  let lo = forward[m - 1]!;
  for (let k = m - 1; k >= 0; k -= 1) {
    const found = lower.lastIndexOf(needle[k]!, lo);
    backward[k] = found;
    lo = found - 1;
  }
  best = consider(best, target, needle, backward);

  // 3. Contiguous substring occurrences (a few — the first is not always the
  //    best, e.g. a later one may sit on a word boundary).
  let foundSubstring = false;
  if (m > 1) {
    let index = lower.indexOf(needle);
    for (let seen = 0; index >= 0 && seen < MAX_SUBSTRING_OCCURRENCES; seen += 1) {
      foundSubstring = true;
      const positions = new Array<number>(m);
      for (let k = 0; k < m; k += 1) {
        positions[k] = index + k;
      }
      best = consider(best, target, needle, positions);
      index = lower.indexOf(needle, index + 1);
    }
  }

  // 4. Word-boundary-first walk for acronym-style queries ("tfr" →
  //    toggleFindReplace, "ewr" → editorWorkbenchRuntime). `latest[k]` is the
  //    last position needle[k] may take while the rest can still match, so the
  //    walk never strands later characters.
  if (!foundSubstring && m > 1) {
    const latest = new Array<number>(m);
    let bound = lower.length - 1;
    for (let k = m - 1; k >= 0; k -= 1) {
      const found = lower.lastIndexOf(needle[k]!, bound);
      latest[k] = found;
      bound = found - 1;
    }
    const positions = new Array<number>(m);
    let from = 0;
    for (let k = 0; k < m; k += 1) {
      const ch = needle[k]!;
      const limit = latest[k]!;
      let chosen = -1;
      // Continuing a run beats jumping to a boundary.
      if (k > 0 && from <= limit && lower[from] === ch) {
        chosen = from;
      } else {
        let probe = lower.indexOf(ch, from);
        while (probe >= 0 && probe <= limit && !isWordBoundary(text, probe)) {
          probe = lower.indexOf(ch, probe + 1);
        }
        chosen = probe >= 0 && probe <= limit ? probe : lower.indexOf(ch, from);
      }
      positions[k] = chosen;
      from = chosen + 1;
    }
    best = consider(best, target, needle, positions);
  }

  return best;
}

function positionsToRanges(positions: readonly number[], offset = 0): FuzzyMatchRange[] {
  const ranges: FuzzyMatchRange[] = [];
  for (const raw of positions) {
    const pos = raw + offset;
    const last = ranges[ranges.length - 1];
    if (last && last.end === pos) {
      last.end = pos + 1;
    } else {
      ranges.push({ start: pos, end: pos + 1 });
    }
  }
  return ranges;
}

interface PreparedCandidate {
  primary: PreparedText;
  /** Final path segment of `primary` when it differs from the whole text. */
  base: PreparedText | null;
  baseOffset: number;
  alts: PreparedText[];
}

function prepareCandidate<T>(candidate: FuzzyCandidate<T>): PreparedCandidate {
  const primary = prepare(candidate.text);
  const baseText = basenameOf(candidate.text);
  const base = baseText !== candidate.text ? prepare(baseText) : null;
  return {
    primary,
    base,
    baseOffset: candidate.text.length - baseText.length,
    alts: (candidate.altTexts ?? []).map(prepare),
  };
}

interface TokenMatch {
  score: number;
  /** Ranges on the primary text (may be empty for alt-only matches). */
  ranges: FuzzyMatchRange[];
}

const PATH_SEPARATOR = /[\\/]/;

/** Best match for one lowercase token across primary, basename and alt texts. */
function matchToken(prepared: PreparedCandidate, token: string): TokenMatch | null {
  let best: TokenMatch | null = null;
  let bestOnPrimary = false;
  const take = (score: number, ranges: FuzzyMatchRange[], onPrimary: boolean) => {
    if (!best || score > best.score) {
      best = { score, ranges };
      bestOnPrimary = onPrimary;
    }
  };

  const primary = alignNeedle(prepared.primary, token);
  if (primary) {
    take(primary.score, positionsToRanges(primary.positions), true);
  }
  if (prepared.base) {
    const base = alignNeedle(prepared.base, token);
    if (base) {
      take(base.score + BASENAME_BONUS, positionsToRanges(base.positions, prepared.baseOffset), true);
    }
  }
  for (const alt of prepared.alts) {
    const altMatch = alignNeedle(alt, token);
    if (altMatch) {
      take(Math.round(altMatch.score * ALT_TEXT_WEIGHT), [], false);
    }
  }

  const found = best as TokenMatch | null;
  // A path-like token ("components/panel") usually matches through a path alt
  // text; still highlight its final segment in the primary text when it fits.
  if (found && !bestOnPrimary && PATH_SEPARATOR.test(token)) {
    const segment = token.split(PATH_SEPARATOR).pop() ?? "";
    if (segment) {
      const target = prepared.base ?? prepared.primary;
      const offset = prepared.base ? prepared.baseOffset : 0;
      const segmentMatch = alignNeedle(target, segment);
      if (segmentMatch) {
        found.ranges = positionsToRanges(segmentMatch.positions, offset);
      }
    }
  }
  return found;
}

interface ScoredCandidate {
  score: number;
  ranges: FuzzyMatchRange[];
}

function scoreCandidate(
  prepared: PreparedCandidate,
  needle: string,
  tokens: readonly string[],
): ScoredCandidate | null {
  if (tokens.length === 1) {
    const match = matchToken(prepared, tokens[0]!);
    return match ? { score: match.score, ranges: match.ranges } : null;
  }

  // Every token must match somewhere; order between tokens does not matter.
  let score = 0;
  const ranges: FuzzyMatchRange[] = [];
  for (const token of tokens) {
    const match = matchToken(prepared, token);
    if (!match) {
      return null;
    }
    score += match.score;
    ranges.push(...match.ranges);
  }
  // The whole query read as one phrase ("go to line") can beat the token sum.
  const phrase = alignNeedle(prepared.primary, needle);
  if (phrase && phrase.score > score) {
    return { score: phrase.score, ranges: positionsToRanges(phrase.positions) };
  }
  ranges.sort((a, b) => a.start - b.start);
  return { score, ranges: mergeRanges(ranges) };
}

function mergeRanges(sorted: readonly FuzzyMatchRange[]): FuzzyMatchRange[] {
  const merged: FuzzyMatchRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

/**
 * Rank candidates by fuzzy score. Empty query preserves caller order (score 0).
 * Ties break by higher recentScore, then lower original index (stable).
 */
export function fuzzyRank<T>(
  candidates: readonly FuzzyCandidate<T>[],
  query: string,
  options: FuzzyRankOptions = {},
): FuzzyMatch<T>[] {
  const limit = options.limit;
  const trimmed = query.trim();

  if (trimmed.length === 0) {
    const preserved = candidates.map((c) => ({
      item: c.item,
      score: 0,
      ranges: [] as readonly FuzzyMatchRange[],
    }));
    return limit === undefined ? preserved : preserved.slice(0, Math.max(0, limit));
  }

  const needle = lowerPreservingIndices(trimmed).replace(/\s+/g, " ");
  const tokens = needle.split(" ").filter(Boolean);
  const scored: Array<FuzzyMatch<T> & { index: number; recent: number }> = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const result = scoreCandidate(prepareCandidate(candidate), needle, tokens);
    if (!result) {
      continue;
    }
    scored.push({
      item: candidate.item,
      score: result.score + (candidate.boost ?? 0),
      ranges: result.ranges,
      index: i,
      recent: candidate.recentScore ?? 0,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (b.recent !== a.recent) {
      return b.recent - a.recent;
    }
    return a.index - b.index;
  });

  const matches: FuzzyMatch<T>[] = scored.map(({ item, score, ranges }) => ({
    item,
    score,
    ranges,
  }));

  return limit === undefined ? matches : matches.slice(0, Math.max(0, limit));
}
