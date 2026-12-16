/**
 * Shared types for the overlay-host subsystem.
 *
 * `OverlayHost.svelte` owns the state and coordinator for the 10 overlays that
 * used to live inline in `+page.svelte`. The host exposes an imperative
 * `OverlayHostApi` (captured by the page via `bind:this`) so the page's
 * retained `$effect`s can drive cross-cutting concerns (close-on-workspace-
 * switch, close-markdown-only-pickers, isAnyOverlayOpen) without the host
 * needing to read the full app snapshot.
 *
 * The two AppShell-rendered overlays (project search panel + workspace context
 * menu) keep their presentational prop shape (defined in `AppShell.svelte`'s
 * prop interfaces). The host hands those shapes back up to the page via
 * exported `$derived` snapshots so AppShell can keep rendering them in its
 * own layout flow — moving the panel out of AppShell's bottom-panel container
 * would change DOM layering, which is out of scope for L14.
 */

import type { ProjectSearchResult } from "../../services/projectSearch";
import type { ProjectSearchDock } from "../../services/projectSearchPrefs";

/** The 10 overlay kinds tracked by `OverlayHost`. */
export type OverlayKind =
  | "quickOpen"
  | "commandPalette"
  | "workspaceSwitcher"
  | "headingJump"
  | "bookmarkList"
  | "snippetInsert"
  | "projectSearch"
  | "addMultiple"
  | "timeline";

/**
 * Imperative surface the host exposes to its parent. The parent captures it
 * via `bind:this` and uses it for the cross-cutting `$effect`s that stayed on
 * the page (they couple to retained snapshot state).
 */
export interface OverlayHostApi {
  /** True when ANY of the 10 overlays is open (drives editor-tools sync). */
  isAnyOverlayOpen: () => boolean;
  /**
   * True when a *modal* overlay owns the keyboard (H30) — excludes the
   * persistent Find-in-Project panel and the workspace context menu, so
   * global shortcuts are not disabled app-wide while those are visible.
   */
  isModalOverlayOpen: () => boolean;
  /** Open a specific overlay, closing the others per the close-others rules. */
  openOverlay: (kind: OverlayKind, options?: OpenOverlayOptions) => void;
  /** Close one overlay. */
  closeOverlay: (kind: OverlayKind) => void;
  /**
   * Close every overlay that should not survive a workspace switch. Mirrors
   * the pre-refactor behavior at `+page.svelte:1553-1575`:
   * closes quickOpen, commandPalette, headingJump, bookmarkList, snippetInsert
   * and cancels in-flight project search. sessionList / addMultiple / timeline
   * are intentionally NOT closed (pre-existing behavior — see L14 changelog).
   */
  closeAllOnWorkspaceSwitch: () => void;
  /**
   * Close markdown-only / host-scoped pickers when the active document is no
   * longer editable Markdown. Mirrors `+page.svelte:1581-1591`. Asymmetric
   * with workspace-switch (bookmark list is NOT closed here) — pinned as
   * pre-existing behavior.
   */
  closeMarkdownOnlyPickers: (language: string | undefined) => void;
  /** Refresh the quick-open catalog (delegated to the registry). */
  refreshQuickOpenCatalog: () => void;
}

export interface OpenOverlayOptions {
  /** For project search: whether to focus the replace field. */
  focusReplace?: boolean;
  /** For project search: limit the search to this folder (absolute path). */
  includeFolder?: string;
}

/** Find in Project file filters ("files to include / exclude", ignore files). */
export interface ProjectSearchFilters {
  /** Comma-separated globs; empty = every file. */
  include: string;
  /** Comma-separated globs; empty = nothing extra excluded. */
  exclude: string;
  /** Honour `.gitignore` / `.ignore` files. */
  useIgnoreFiles: boolean;
}

/** Snapshot of the project-search panel state (fed to AppShell's prop). */
export interface ProjectSearchPanelState {
  open: boolean;
  heightPx: number;
  focusNonce: number;
  focusReplace: boolean;
  query: string;
  replaceValue: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  queryError: string;
  results: ProjectSearchResult[];
  running: boolean;
  status: string;
  filters: ProjectSearchFilters;
  /** Under the editor or in a column beside it (persisted). */
  dock: ProjectSearchDock;
  /** Width when docked at the side (persisted). */
  widthPx: number;
}

/**
 * The OverlayHost instance surface as seen by its parent (captured via
 * `bind:this`). Svelte 5 exposes a component instance as a proxy object
 * whose properties are the exported `const`s. `AppShellHost` reads these to
 * wire the AppShell-rendered overlays (project search + workspace context
 * menu) and `+page.svelte` reads `api` for the cross-cutting `$effect`s.
 */
export interface OverlayHostBound {
  api: OverlayHostApi;
  /**
   * Reactive "any of the 10 overlays is open" flag. Prefer reading this from
   * `$effect`s / `$derived`s over calling `api.isAnyOverlayOpen()` — the
   * function form is for imperative checks and does not establish a Svelte
   * dependency when only the return value is discarded.
   */
  anyOverlayOpen: boolean;
  projectSearchPanelState: ProjectSearchPanelState;
  persistProjectSearchHeight: () => void;
  /** Internal setter — exposes the project-search query field setters. */
  setProjectSearchQuery: (query: string) => void;
  setProjectSearchReplace: (replace: string) => void;
  setProjectSearchCaseSensitive: (value: boolean) => void;
  setProjectSearchWholeWord: (value: boolean) => void;
  setProjectSearchRegex: (value: boolean) => void;
  setProjectSearchHeight: (heightPx: number) => void;
  setProjectSearchFilters: (patch: Partial<ProjectSearchFilters>) => void;
  setProjectSearchDock: (dock: ProjectSearchDock) => void;
  setProjectSearchWidth: (widthPx: number) => void;
  runProjectSearch: () => Promise<void>;
  replaceAllInProject: () => Promise<void>;
  projectSearchReplaceActions: ProjectSearchReplaceActions;
  openProjectSearchResult: (
    path: string,
    match: ProjectSearchResultTarget,
    options?: { focusEditor?: boolean },
  ) => Promise<void>;
}

/**
 * Per-row and preview actions of the Find in Project list. A match is named
 * by its start offset (`ProjectSearchMatch.from`).
 */
export interface ProjectSearchReplaceActions {
  /** Open the replace preview, showing `path` first when given. */
  preview: (path?: string) => void;
  /** Replace in one file, or only in one of its matches. */
  replace: (path: string, matchFrom?: number) => void;
  /** Remove a file, or one match, from the list (and from Replace All). */
  dismiss: (path: string, matchFrom?: number) => void;
}

/** Where a clicked project-search result lands (1-based line/column). */
export interface ProjectSearchResultTarget {
  line: number;
  column: number;
  length: number;
}
