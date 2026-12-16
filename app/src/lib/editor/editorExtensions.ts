/**
 * Instance-owned CodeMirror extension assembly.
 *
 * Extension groups are reconfigured independently via compartments. Each
 * editor controller owns its own compartment instances so simultaneous panes
 * never share mutable configuration slots (especially search highlight).
 *
 * Base keymap precedence (first match wins inside `keymap.of`):
 * 1. `indentWithTab` — Tab / Shift-Tab indent
 * 2. `defaultKeymap` — movement, delete, select-all, add-cursor, etc.
 * 3. `historyKeymap` — Mod-z / Mod-y (and platform variants)
 *
 * Ahead of every editor keymap, `appCommandChordGuard` takes any chord bound
 * to an app command (defaults plus user overrides) away from CodeMirror, so
 * the window keymap runs it once. Without it, chords both sides bind — undo /
 * redo, indent / outdent (Mod-[ / Mod-]), move line (Alt-ArrowUp / Down), the
 * fold chords and Ctrl-Space — ran twice per press. See `editorAppChords.ts`.
 *
 * CodeMirror's `searchKeymap` is deliberately not installed. Every chord in it
 * belongs to an app command: Mod-f / Mod-g / F3 opened CodeMirror's own search
 * panel next to the app's find panel, Mod-Alt-g opened its go-to-line prompt,
 * and Mod-d / Mod-Shift-l ran a second time after the app command (the window
 * keymap still sees the event), so one Cmd+D selected two occurrences. Find,
 * find next/previous, go to line and occurrence selection all run through
 * app commands, which honour user binding overrides.
 *
 * `allowMultipleSelections` enables native multi-cursor / column selection so
 * modifier-click, column-drag, and occurrence commands work across all panes.
 *
 * The `snippets` compartment holds the Tab/Escape snippet keymap (M6);
 * snippet completion entries are merged into the `completion` compartment.
 * `landmarks` holds bookmarks (M7.2). The `fold` compartment is owned by M4;
 * `completion` by M5/M6 (`completionExtension` — pairs, words, snippets).
 */
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import type { CompletionSource } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { search } from "@codemirror/search";
import { EditorView, ViewPlugin, drawSelection, keymap, lineNumbers } from "@codemirror/view";
import { createSyntaxHighlightExtension } from "./editorHighlight";
import {
  getLanguageSupport,
  type EditorLanguageId,
} from "./editorLanguage";
import { foldBaseExtension, foldGutterExtension } from "./editorFold";
import { minimapExtension } from "./editorMinimap";
import { completionExtension } from "./editorCompletion";
import { snippetExtension } from "./editorSnippets";
import { bookmarkLandmarksExtension, bookmarkStaticExtension } from "./editorBookmarks";
import { createPlaintextSymbolDecorations } from "./plaintextDecorations";
import { emptySelectionClipboardExtension } from "./editorClipboard";
import { appCommandChordGuard } from "./editorAppChords";
import { searchScopeField } from "./searchScope";
import { searchScrollMarkers } from "./searchScrollMarkers";

/** Named groups assembled into the editor state. */
export type EditorExtensionGroupName =
  | "base"
  | "theme"
  | "language"
  | "highlight"
  | "decorations"
  | "search"
  | "minimap"
  | "fold"
  | "completion"
  | "snippets"
  | "landmarks"
  | "updateListener";

/**
 * Documented keymap order. Tests assert this sequence so future feature
 * keymaps can be inserted intentionally rather than by accident.
 *
 * Mirrors the base precedence above.
 */
export const BASE_KEYMAP_PRECEDENCE = [
  "indentWithTab",
  "defaultKeymap",
  "historyKeymap",
] as const;

export type EditorExtensionCompartments = {
  lineWrap: Compartment;
  fontSize: Compartment;
  language: Compartment;
  highlight: Compartment;
  decoration: Compartment;
  searchHighlight: Compartment;
  minimap: Compartment;
  /** M4 — fold gutter only; base folding StateField stays outside this compartment. */
  fold: Compartment;
  /** M5 — auto-close pairs + document-word completion; reconfigured via the two flags. */
  completion: Compartment;
  /** M6 seam — snippet expansion. */
  snippets: Compartment;
  /** M7 seam — bookmarks / landmarks. */
  landmarks: Compartment;
};

export type BuildEditorExtensionsOptions = {
  compartments: EditorExtensionCompartments;
  language: EditorLanguageId;
  showMinimap: boolean;
  /** Fold gutter visibility (default on). Fold commands work even when hidden. */
  showFoldGutter?: boolean;
  /** Line wrapping (default off). Baked into initial state; live toggles use the compartment. */
  wrapLines?: boolean;
  /** Zoom percent (default 100). Baked into initial state; live toggles use the compartment. */
  zoomPercent?: number;
  /** Plaintext symbol decorations (default on for plaintext). */
  decoratePlaintextSymbols?: boolean;
  /**
   * Auto-close bracket/quote pairs (default on). Reconfigures the completion
   * compartment live via `completionExtension`.
   */
  autoClosePairs?: boolean;
  /**
   * Automatic completion suggestions while typing (default off). Manual
   * completion (`Ctrl+Space` / `edit.triggerCompletion`) works either way.
   */
  autoSuggest?: boolean;
  /**
   * When true (Markdown documents), register the snippet keymap and accept a
   * snippet completion source. Non-Markdown keeps the compartment empty.
   */
  snippetsEnabled?: boolean;
  /** Optional Markdown snippet completion source (M6). */
  snippetSource?: CompletionSource | null;
  /** Optional update listener (dirty reporting, cursor). */
  updateListener?: Extension;
};

export function createEditorExtensionCompartments(): EditorExtensionCompartments {
  return {
    lineWrap: new Compartment(),
    fontSize: new Compartment(),
    language: new Compartment(),
    highlight: new Compartment(),
    decoration: new Compartment(),
    searchHighlight: new Compartment(),
    minimap: new Compartment(),
    fold: new Compartment(),
    completion: new Compartment(),
    snippets: new Compartment(),
    landmarks: new Compartment(),
  };
}

/**
 * Themes are `StyleModule`s: mounting one inserts its rules into the document
 * and style-mod never removes them. Building a fresh theme per `EditorState`
 * (one per document open, one per tab switch) or per zoom/wrap toggle therefore
 * grows the CSSOM without bound for the lifetime of the session, slowing every
 * style recalculation. Every theme in this module is built once and shared;
 * value-dependent themes are memoized on the value that actually reaches CSS,
 * which keeps the number of inserted rule sets finite.
 */
let baseFontSizeTheme: Extension | null = null;
const zoomFontSizeThemes = new Map<number, Extension>();
let wrapLinesTheme: Extension | null = null;
let surfaceTheme: Extension | null = null;

const NO_EXTENSION: Extension = [];

function baseFontSizeExtension(): Extension {
  baseFontSizeTheme ??= EditorView.theme({
    "&": {
      fontSize: "var(--font-size-editor, 13px)",
    },
  });
  return baseFontSizeTheme;
}

function zoomFontSizeExtension(zoomPercent: number): Extension {
  if (zoomPercent === 100) {
    return baseFontSizeExtension();
  }
  // Keep the base size live so appearance changes also affect zoomed editors.
  const cached = zoomFontSizeThemes.get(zoomPercent);
  if (cached) {
    return cached;
  }
  const theme = EditorView.theme({
    "&": {
      fontSize: `calc(var(--font-size-editor, 13px) * ${zoomPercent / 100})`,
    },
  });
  zoomFontSizeThemes.set(zoomPercent, theme);
  return theme;
}

function wrapLinesExtension(wrapLines: boolean): Extension {
  if (!wrapLines) {
    return NO_EXTENSION;
  }
  wrapLinesTheme ??= [
    EditorView.lineWrapping,
    EditorView.theme({
      ".cm-scroller": {
        overflowX: "hidden",
      },
    }),
  ];
  return wrapLinesTheme;
}

function plaintextDecorationExtension(
  language: EditorLanguageId,
  decoratePlaintextSymbols: boolean,
): Extension {
  if (language !== "plaintext" || !decoratePlaintextSymbols) {
    return [];
  }
  return [createPlaintextSymbolDecorations()];
}

const appearanceMeasure = ViewPlugin.define(view => {
  const changed = () => view.requestMeasure();
  const root = view.dom.ownerDocument.documentElement;
  const fonts = view.dom.ownerDocument.fonts;
  root.addEventListener("appearancechange", changed);
  fonts?.addEventListener("loadingdone", changed);
  return { destroy() { root.removeEventListener("appearancechange", changed); fonts?.removeEventListener("loadingdone", changed); } };
});

function editorSurfaceTheme(): Extension {
  surfaceTheme ??= EditorView.theme({
    "&": {
      height: "100%",
      width: "100%",
      maxWidth: "100%",
      fontFamily: "var(--font-family-mono)",
      color: "var(--color-text-primary)",
      backgroundColor: "var(--color-surface-1)",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-family-mono)",
      lineHeight: "var(--line-height-code, 1.5)",
      fontVariantLigatures: "var(--code-ligatures, none)",
      letterSpacing: "var(--text-letter-spacing, 0px)",
    },
    ".cm-content, .cm-gutter": {
      minHeight: "100%",
    },
    ".cm-content": {
      caretColor: "var(--color-text-primary)",
      // The area on either side of the text is flexible: `auto` inline margins
      // absorb whatever the editor is wider than the text column, so the text
      // sits centred in a wide pane instead of pinned to the gutter. With
      // `--editor-text-max-width: none` the column fills the pane as before.
      maxWidth: "var(--editor-text-max-width, none)",
      marginInline: "auto",
      paddingInline: "var(--editor-text-padding-x, 4px)",
    },
    ".cm-gutters": {
      backgroundColor: "var(--color-surface-1)",
      color: "var(--color-text-secondary)",
      borderRight: "1px solid var(--color-border-subtle)",
    },
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-activeLine, .cm-activeLineGutter": {
      backgroundColor: "var(--color-hover)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--color-text-primary)",
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "var(--color-selection, rgba(48, 100, 180, 0.3))",
    },
    ".cm-minimap-gutter": {
      borderLeft: "1px solid var(--color-border-subtle)",
      backgroundColor: "var(--color-surface-1)",
    },
    ".cm-minimap-overlay-container .cm-minimap-overlay": {
      background: "var(--color-hover)",
    },
  });
  return surfaceTheme;
}

/** Ordered extension list with named group markers for tests. */
export type NamedExtensionGroup = {
  name: EditorExtensionGroupName;
  extensions: Extension[];
};

export function buildNamedExtensionGroups(
  options: BuildEditorExtensionsOptions,
): NamedExtensionGroup[] {
  const {
    compartments,
    language,
    showMinimap,
    showFoldGutter = true,
    wrapLines = false,
    zoomPercent = 100,
    decoratePlaintextSymbols = true,
    autoClosePairs = true,
    autoSuggest = false,
    snippetsEnabled = false,
    snippetSource = null,
    updateListener,
  } = options;

  return [
    {
      name: "base",
      extensions: [
        lineNumbers(),
        history(),
        EditorState.allowMultipleSelections.of(true),
        drawSelection(),
        // Copy/Cut with an empty selection do nothing (no line-wise copy).
        emptySelectionClipboardExtension(),
        // Search state only (no keymap, so no CodeMirror search panel); the
        // app's find panel drives `RegExpCursor` directly.
        search(),
        // Find in selection: the scope the find panel searches when limited to it.
        searchScopeField,
        // Find matches marked on the vertical scrollbar while a query is highlighted.
        searchScrollMarkers,
        // Highest precedence: app-bound chords go to the window keymap only.
        appCommandChordGuard(),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        compartments.lineWrap.of(wrapLinesExtension(wrapLines)),
        compartments.fontSize.of(zoomFontSizeExtension(zoomPercent)),
      ],
    },
    {
      name: "language",
      extensions: [compartments.language.of(getLanguageSupport(language) ?? [])],
    },
    {
      name: "highlight",
      extensions: [compartments.highlight.of(createSyntaxHighlightExtension())],
    },
    {
      name: "decorations",
      extensions: [
        compartments.decoration.of(
          plaintextDecorationExtension(language, decoratePlaintextSymbols),
        ),
      ],
    },
    {
      name: "search",
      extensions: [compartments.searchHighlight.of([])],
    },
    {
      name: "minimap",
      extensions: [compartments.minimap.of(minimapExtension(showMinimap))],
    },
    {
      name: "fold",
      // foldGutter() embeds codeFolding()'s StateField — keep the whole fold
      // bundle outside the compartment. The compartment only holds a CSS hide
      // theme when the gutter is off (never add/remove the StateField).
      extensions: [
        foldBaseExtension(),
        compartments.fold.of(foldGutterExtension(showFoldGutter)),
      ],
    },
    {
      name: "completion",
      extensions: [
        compartments.completion.of(
          completionExtension({ autoClosePairs, autoSuggest, snippetSource }),
        ),
      ],
    },
    {
      name: "snippets",
      extensions: [
        compartments.snippets.of(snippetExtension({ enabled: snippetsEnabled })),
      ],
    },
    {
      name: "landmarks",
      // The bookmark `StateField` (`bookmarkField`) must NOT live inside a
      // reconfigurable `Compartment` — replacing it after mount deadlocks
      // CodeMirror's facet resolver (infinite `flatten`/`inner` recursion, the
      // same freeze documented in `editorFold.ts` for `codeFolding()`). So the
      // field is mounted as a static extension, while the gutter + theme — the
      // parts a future "hide bookmark gutter" toggle would actually flip — go
      // inside the compartment. That makes `landmarks.reconfigure([])` work,
      // which the previous bundle-as-static-extension silently no-op'd.
      extensions: [
        bookmarkStaticExtension(),
        compartments.landmarks.of(bookmarkLandmarksExtension()),
      ],
    },
    {
      name: "theme",
      extensions: [editorSurfaceTheme(), appearanceMeasure],
    },
    {
      name: "updateListener",
      extensions: updateListener ? [updateListener] : [],
    },
  ];
}

export function flattenExtensionGroups(groups: NamedExtensionGroup[]): Extension[] {
  return groups.flatMap((group) => group.extensions);
}

export function buildEditorExtensions(options: BuildEditorExtensionsOptions): Extension[] {
  return flattenExtensionGroups(buildNamedExtensionGroups(options));
}

export function applyWrap(
  view: EditorView,
  lineWrapCompartment: Compartment,
  nextWrap: boolean,
): void {
  view.dispatch({
    effects: lineWrapCompartment.reconfigure(wrapLinesExtension(nextWrap)),
  });
}

export function applyZoom(
  view: EditorView,
  fontSizeCompartment: Compartment,
  nextZoom: number,
): void {
  view.dispatch({
    effects: fontSizeCompartment.reconfigure(zoomFontSizeExtension(nextZoom)),
  });
}
