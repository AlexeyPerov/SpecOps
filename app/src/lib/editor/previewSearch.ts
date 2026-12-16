/**
 * Find in a rendered (read-only) preview, e.g. a Markdown file shown as a
 * preview only. Implements the slice of the editor runner the find panel
 * uses, so the panel works the same way over the text the user sees.
 *
 * The preview's text nodes are flattened into one string (a line break between
 * blocks, so a match cannot silently run across paragraphs) and matched with
 * the editor's query engine. Matches are shown with the CSS Custom Highlight
 * API — no DOM mutation, so rendered links and code are untouched — and the
 * current match is scrolled into view.
 */
import { Text } from "@codemirror/state";
import { findAllRangesInText, type MatchRange, type SearchQuery } from "./searchQuery";
import type { EditorCommandRunner, EditorFindNextOptions, MatchInfo } from "../types/editor";

/**
 * What the find panel needs from a search target. Find in selection and
 * selecting every match are optional: the rendered preview has no editor
 * selection.
 */
export type FindTarget = Pick<
  EditorCommandRunner,
  "setSearchQuery" | "findNext" | "findPrevious" | "replaceAndFindNext" | "replaceAll" | "getMatchInfo"
> &
  Partial<Pick<EditorCommandRunner, "setSearchScope" | "getSearchScopeInfo" | "selectAllMatches">>;

export const PREVIEW_MATCH_HIGHLIGHT = "specops-preview-match";
export const PREVIEW_CURRENT_HIGHLIGHT = "specops-preview-match-current";
/** Highlights drawn at most (a broad query over a huge preview stays cheap). */
const MAX_HIGHLIGHTS = 5_000;

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIV", "DL", "DT", "FIGCAPTION",
  "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV",
  "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TD", "TH", "TR", "UL", "BR",
]);

interface Segment {
  node: globalThis.Text;
  /** Offset of the node's first character in the flattened text. */
  start: number;
}

interface Flattened {
  text: string;
  segments: Segment[];
}

function closestBlock(node: Node, root: HTMLElement): Element | null {
  let current = node.parentElement;
  while (current && current !== root) {
    if (BLOCK_TAGS.has(current.tagName)) {
      return current;
    }
    current = current.parentElement;
  }
  return root;
}

function flatten(root: HTMLElement): Flattened {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: Segment[] = [];
  let text = "";
  let lastBlock: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? "";
    if (!value) continue;
    const block = closestBlock(node, root);
    if (lastBlock && block !== lastBlock && !text.endsWith("\n")) {
      text += "\n";
    }
    lastBlock = block;
    segments.push({ node: node as globalThis.Text, start: text.length });
    text += value;
  }
  return { text, segments };
}

/** Map a flattened offset to a DOM position (end positions stay in the previous node). */
function locate(segments: readonly Segment[], offset: number, isEnd: boolean): [Node, number] | null {
  let low = 0;
  let high = segments.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (segments[mid]!.start <= offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (found < 0) {
    return segments[0] ? [segments[0].node, 0] : null;
  }
  const segment = segments[found]!;
  const length = segment.node.length;
  const within = offset - segment.start;
  if (within <= length) {
    if (within === 0 && isEnd && found > 0) {
      const previous = segments[found - 1]!;
      return [previous.node, previous.node.length];
    }
    return [segment.node, within];
  }
  // A synthetic line break between blocks: start at the next node, end at this one.
  if (isEnd) {
    return [segment.node, length];
  }
  const next = segments[found + 1];
  return next ? [next.node, 0] : [segment.node, length];
}

function toRange(root: HTMLElement, segments: readonly Segment[], match: MatchRange): Range | null {
  const start = locate(segments, match.from, false);
  const end = locate(segments, match.to, true);
  if (!start || !end) return null;
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(start[0], start[1]);
    range.setEnd(end[0], end[1]);
  } catch {
    return null;
  }
  return range;
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };

function highlightRegistry(): { registry: HighlightRegistry; Highlight: new (...ranges: Range[]) => unknown } | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  return css?.highlights && Highlight ? { registry: css.highlights, Highlight } : null;
}

function scrollRangeIntoView(root: HTMLElement, range: Range): void {
  if (typeof range.getBoundingClientRect !== "function") return;
  const rect = range.getBoundingClientRect();
  const box = root.getBoundingClientRect();
  if (rect.height === 0 && rect.width === 0) return;
  if (rect.top < box.top || rect.bottom > box.bottom) {
    root.scrollTop += rect.top - box.top - box.height / 2;
  }
  if (rect.left < box.left || rect.right > box.right) {
    root.scrollLeft += rect.left - box.left - box.width / 2;
  }
}

export interface PreviewSearch extends FindTarget {
  /** Remove highlights and forget the current match. */
  clear: () => void;
}

export function createPreviewSearch(getRoot: () => HTMLElement | null): PreviewSearch {
  /** Flattened offset of the current match start. */
  let currentStart: number | null = null;

  function compute(activeQuery: SearchQuery) {
    const root = getRoot();
    if (!root || !activeQuery.text) return null;
    const flat = flatten(root);
    const matches = findAllRangesInText(Text.of(flat.text.split("\n")), activeQuery)
      .filter((match) => match.to > match.from);
    return { root, flat, matches };
  }

  function paint(state: ReturnType<typeof compute>): void {
    const api = highlightRegistry();
    if (!api) return;
    if (!state || state.matches.length === 0) {
      api.registry.delete(PREVIEW_MATCH_HIGHLIGHT);
      api.registry.delete(PREVIEW_CURRENT_HIGHLIGHT);
      return;
    }
    const ranges: Range[] = [];
    let current: Range | null = null;
    for (const match of state.matches.slice(0, MAX_HIGHLIGHTS)) {
      const range = toRange(state.root, state.flat.segments, match);
      if (!range) continue;
      if (match.from === currentStart) current = range;
      else ranges.push(range);
    }
    api.registry.set(PREVIEW_MATCH_HIGHLIGHT, new api.Highlight(...ranges));
    if (current) api.registry.set(PREVIEW_CURRENT_HIGHLIGHT, new api.Highlight(current));
    else api.registry.delete(PREVIEW_CURRENT_HIGHLIGHT);
  }

  function select(state: NonNullable<ReturnType<typeof compute>>, match: MatchRange): void {
    currentStart = match.from;
    paint(state);
    const range = toRange(state.root, state.flat.segments, match);
    if (range) scrollRangeIntoView(state.root, range);
  }

  function step(activeQuery: SearchQuery, direction: 1 | -1, includeCurrent: boolean): boolean {
    const state = compute(activeQuery);
    if (!state || state.matches.length === 0) {
      paint(state);
      return false;
    }
    const { matches } = state;
    let next: MatchRange | undefined;
    if (direction === 1) {
      const from = currentStart ?? -1;
      next = matches.find((match) => (includeCurrent ? match.from >= from : match.from > from)) ?? matches[0];
    } else {
      const from = currentStart ?? Number.POSITIVE_INFINITY;
      next = [...matches].reverse().find((match) => match.from < from) ?? matches[matches.length - 1];
    }
    select(state, next!);
    return true;
  }

  return {
    setSearchQuery(nextQuery) {
      if (!nextQuery.text) {
        currentStart = null;
        paint(null);
        return;
      }
      paint(compute(nextQuery));
    },
    findNext(activeQuery, options?: EditorFindNextOptions) {
      return step(activeQuery, 1, options?.includeCurrent === true);
    },
    findPrevious(activeQuery) {
      return step(activeQuery, -1, false);
    },
    // A rendered preview is read-only.
    replaceAndFindNext: () => false,
    replaceAll: () => 0,
    getMatchInfo(activeQuery): MatchInfo {
      const state = compute(activeQuery);
      // The preview may have re-rendered since the last step: repaint.
      paint(state);
      if (!state) return { total: 0, current: 0 };
      const index = state.matches.findIndex((match) => match.from === currentStart);
      return { total: state.matches.length, current: index + 1 };
    },
    clear() {
      currentStart = null;
      paint(null);
    },
  };
}
