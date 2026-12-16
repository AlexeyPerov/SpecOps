/**
 * Search match markers on the editor's vertical scrollbar.
 *
 * While the find panel highlights a query, every match also shows as a tick
 * on the scrollbar track at its place in the document, so the user can see
 * where the matches are in a long file; the current match (the one selected)
 * stands out. Markers sit over the scrollbar and let clicks through, so the
 * scrollbar keeps working as before. With scrollbars that take no room
 * (overlay scrollbars) they get a narrow strip at the editor's right edge.
 *
 * The query comes from {@link activeSearchQuery}, which the search highlight
 * provides, so markers appear and go with the highlights. The whole document
 * is scanned (only the find scope for an in-selection query), at most
 * {@link MAX_SCROLL_MARKER_MATCHES} matches; after an edit the known matches
 * are moved with the text at once and the document is rescanned shortly after.
 */
import { Facet, type ChangeDesc, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import {
  findAllRangesInScope,
  findAllRangesInText,
  type MatchRange,
  type SearchQuery,
} from "./searchQuery";
import { getSearchScope } from "./searchScope";

/** The query the find panel currently highlights (`null`: none). */
export const activeSearchQuery = Facet.define<SearchQuery, SearchQuery | null>({
  combine: (values) => values[0] ?? null,
});

/** Matches shown at most; past this the first ones are shown. */
export const MAX_SCROLL_MARKER_MATCHES = 10_000;
/** Delay before rescanning the document after an edit. */
const RESCAN_DELAY_MS = 150;
/** Smallest marker, in pixels, so a match in a long file stays visible. */
const MIN_MARKER_HEIGHT = 2;
/** Strip width when the scrollbar takes no room (overlay scrollbars). */
const OVERLAY_TRACK_WIDTH = 6;

/** A marker on the track, in pixels from the track top. */
export interface TrackMark {
  top: number;
  height: number;
}

/**
 * Round marks to whole pixels (at least {@link MIN_MARKER_HEIGHT} tall) and
 * merge marks that touch or overlap, so the number of drawn markers stays
 * bounded by the track height however many matches there are. `marks` must be
 * sorted by `top`.
 */
export function mergeTrackMarks(marks: readonly TrackMark[]): TrackMark[] {
  const merged: TrackMark[] = [];
  for (const mark of marks) {
    const top = Math.round(mark.top);
    const bottom = top + Math.max(MIN_MARKER_HEIGHT, Math.round(mark.height));
    const last = merged.at(-1);
    if (last && top <= last.top + last.height) {
      last.height = Math.max(last.height, bottom - last.top);
    } else {
      merged.push({ top, height: bottom - top });
    }
  }
  return merged;
}

/** Move known matches with an edit; matches whose text was removed are dropped. */
function mapMatches(matches: readonly MatchRange[], changes: ChangeDesc): MatchRange[] {
  const mapped: MatchRange[] = [];
  for (const match of matches) {
    const from = changes.mapPos(match.from, 1);
    const to = changes.mapPos(match.to, -1);
    // A match whose text was deleted collapses (or inverts); an empty match stays.
    if (to > from || (to === from && match.from === match.to)) {
      mapped.push({ from, to });
    }
  }
  return mapped;
}

function scanMatches(state: EditorState, query: SearchQuery): MatchRange[] {
  if (query.inSelection) {
    return findAllRangesInScope(state.doc, query, getSearchScope(state), MAX_SCROLL_MARKER_MATCHES);
  }
  return findAllRangesInText(state.doc, query, undefined, MAX_SCROLL_MARKER_MATCHES);
}

/** The match exactly covered by the main selection, if any (matches are sorted). */
function currentMatch(matches: readonly MatchRange[], state: EditorState): MatchRange | null {
  const { from, to } = state.selection.main;
  let low = 0;
  let high = matches.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const match = matches[mid]!;
    if (match.from < from) low = mid + 1;
    else if (match.from > from) high = mid - 1;
    else return match.to === to ? match : null;
  }
  return null;
}

interface MarkerLayout {
  top: number;
  right: number;
  width: number;
  height: number;
  marks: TrackMark[];
  current: TrackMark | null;
}

class SearchScrollMarkers {
  private dom: HTMLElement | null = null;
  /** Marks last drawn, so a selection move redraws only the current marker. */
  private drawnMarks: TrackMark[] | null = null;
  private currentEl: HTMLElement | null = null;
  private query: SearchQuery | null;
  private matches: MatchRange[] = [];
  /** Merged track marks from the last layout; rebuilt when positions may move. */
  private marks: TrackMark[] = [];
  private marksDirty = true;
  private rescanTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly view: EditorView) {
    this.query = view.state.facet(activeSearchQuery);
    this.collect();
  }

  update(update: ViewUpdate): void {
    const query = update.state.facet(activeSearchQuery);
    const scopeChanged =
      query?.inSelection === true && getSearchScope(update.startState) !== getSearchScope(update.state);
    if (query !== this.query || scopeChanged) {
      this.query = query;
      this.cancelRescan();
      this.collect();
      return;
    }
    if (!query) {
      return;
    }
    if (update.docChanged) {
      this.matches = mapMatches(this.matches, update.changes);
      this.marksDirty = true;
      this.scheduleRescan();
      this.measure();
    } else if (update.geometryChanged || update.heightChanged) {
      this.marksDirty = true;
      this.measure();
    } else if (update.selectionSet) {
      // Only the current marker can change.
      this.measure();
    }
  }

  destroy(): void {
    this.cancelRescan();
    this.dom?.remove();
    this.dom = null;
  }

  private collect(): void {
    this.matches = this.query ? scanMatches(this.view.state, this.query) : [];
    this.marksDirty = true;
    this.measure();
  }

  private scheduleRescan(): void {
    this.cancelRescan();
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = null;
      this.collect();
    }, RESCAN_DELAY_MS);
  }

  private cancelRescan(): void {
    if (this.rescanTimer) {
      clearTimeout(this.rescanTimer);
      this.rescanTimer = null;
    }
  }

  private measure(): void {
    this.view.requestMeasure({
      key: this,
      read: (view) => this.readLayout(view),
      write: (layout) => this.writeLayout(layout),
    });
  }

  private readLayout(view: EditorView): MarkerLayout | null {
    if (!this.query || this.matches.length === 0) {
      return null;
    }
    const scroller = view.scrollDOM;
    const trackHeight = scroller.clientHeight;
    const scrollHeight = scroller.scrollHeight;
    if (trackHeight <= 0 || scrollHeight <= 0) {
      return null;
    }
    const editorRect = view.dom.getBoundingClientRect();
    const scrollRect = scroller.getBoundingClientRect();
    // Where the document starts inside the scrolled content (top padding).
    const documentOffset = view.documentTop - scrollRect.top + scroller.scrollTop;
    const scale = trackHeight / scrollHeight;
    const toTrack = (match: MatchRange): TrackMark => {
      const block = view.lineBlockAt(match.from);
      return { top: (documentOffset + block.top) * scale, height: block.height * scale };
    };
    if (this.marksDirty) {
      this.marks = mergeTrackMarks(this.matches.map(toTrack));
      this.marksDirty = false;
    }
    const current = currentMatch(this.matches, view.state);
    const scrollbarWidth = scroller.offsetWidth - scroller.clientWidth;
    return {
      top: scrollRect.top - editorRect.top + scroller.clientTop,
      right: editorRect.right - scrollRect.right,
      width: scrollbarWidth > 0 ? scrollbarWidth : OVERLAY_TRACK_WIDTH,
      height: trackHeight,
      marks: this.marks,
      current: current ? mergeTrackMarks([toTrack(current)])[0]! : null,
    };
  }

  private writeLayout(layout: MarkerLayout | null): void {
    if (!layout) {
      this.dom?.remove();
      this.dom = null;
      this.drawnMarks = null;
      this.currentEl = null;
      return;
    }
    if (!this.dom) {
      this.dom = document.createElement("div");
      this.dom.className = "cm-search-scroll-markers";
      this.dom.setAttribute("aria-hidden", "true");
    }
    if (this.dom.parentNode !== this.view.dom) {
      this.view.dom.appendChild(this.dom);
    }
    const style = this.dom.style;
    style.top = `${layout.top}px`;
    style.right = `${layout.right}px`;
    style.width = `${layout.width}px`;
    style.height = `${layout.height}px`;
    if (layout.marks !== this.drawnMarks) {
      this.drawnMarks = layout.marks;
      this.currentEl = markerElement("cm-search-scroll-marker cm-search-scroll-marker-current");
      this.dom.replaceChildren(
        ...layout.marks.map((mark) => placeMarker(markerElement("cm-search-scroll-marker"), mark)),
        this.currentEl,
      );
    }
    if (this.currentEl) {
      if (layout.current) {
        placeMarker(this.currentEl, layout.current);
        this.currentEl.style.display = "";
      } else {
        this.currentEl.style.display = "none";
      }
    }
  }
}

function markerElement(className: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function placeMarker(el: HTMLElement, mark: TrackMark): HTMLElement {
  el.style.top = `${mark.top}px`;
  el.style.height = `${mark.height}px`;
  return el;
}

const scrollMarkersTheme = EditorView.baseTheme({
  ".cm-search-scroll-markers": {
    position: "absolute",
    pointerEvents: "none",
    zIndex: "2",
  },
  ".cm-search-scroll-marker": {
    position: "absolute",
    left: "2px",
    right: "2px",
    borderRadius: "1px",
    backgroundColor: "var(--color-search-match-current, rgba(255, 150, 50, 0.75))",
  },
  ".cm-search-scroll-marker-current": {
    left: "0",
    right: "0",
    backgroundColor: "var(--color-accent, #3b82f6)",
  },
});

/** Draws the markers; install once per editor (the query comes from {@link activeSearchQuery}). */
export const searchScrollMarkers: Extension = [ViewPlugin.fromClass(SearchScrollMarkers), scrollMarkersTheme];
