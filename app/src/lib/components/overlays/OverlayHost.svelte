<script lang="ts">
  /**
   * OverlayHost — owns the state and coordination for the 10 overlays that
   * used to live inline in `+page.svelte`:
   *
   *   5 pickers ......... QuickOpen, CommandPalette, HeadingJump,
   *                       BookmarkList, SnippetInsert
   *   3 dialogs ......... SessionList, AddMultipleWorkspaces, SessionTimeline
   *   1 inline panel .... ProjectSearch (bottom panel)
   *
   * The pickers and the three dialogs are rendered here (they were previously
   * rendered inside `AppShell.svelte`). ProjectSearch and WorkspaceContextMenu
   * stay rendered inside `AppShell` (they need AppShell's bottom-panel
   * container and the `bind:this` element ref respectively) — this host just
   * owns their state and exposes it upward via `$bindable`-friendly getters
   * so `AppShellHost` can thread the props.
   *
   * The parent captures the imperative {@link OverlayHostApi} via `bind:this`
   * and uses it from the three cross-cutting `$effect`s that stayed on the
   * page (they fuse retained snapshot state with picker state — see the L14
   * changelog).
   */
  import AddMultipleWorkspacesModal from "../AddMultipleWorkspacesModal.svelte";
  import SessionTimelineDialog from "../SessionTimelineDialog.svelte";
  import { loadLazyPicker } from "../lazyPicker";
  import { DEFAULT_CONSOLE_HEIGHT_PX } from "../../services/consoleTabPrefs";
  import { rankCommands } from "../../picker/commandRanking";
  import { rankFiles } from "../../picker/fileRanking";
  import { parseQuickOpenQuery } from "../../picker/quickOpenQuery";
  import { rankHeadings } from "../../picker/headingRanking";
  import { rankSnippets } from "../../picker/snippetRanking";
  import type { AppCommandId } from "../../domain/contracts";
  import type { ProjectSearchResult } from "../../services/projectSearch";
  import type {
    MarkdownHeadingSnapshot,
    EditorBookmarkSnapshot,
    EditorHostIdentity,
  } from "../../types/editor";
  import {
    createOverlayHostHandlers,
    computeProjectSearchQueryError,
    type ProjectSearchQueryState,
  } from "./overlayHostHandlers";
  import { createOverlayCoordinator } from "./overlayCoordinator";
  import type {
    OverlayHostApi,
    OverlayKind,
    OpenOverlayOptions,
    ProjectSearchFilters,
    ProjectSearchPanelState,
    ProjectSearchReplaceActions,
    ProjectSearchResultTarget,
  } from "./overlayHostTypes";
  import ProjectReplacePreviewDialog from "../ProjectReplacePreviewDialog.svelte";
  import { totalMatchCount, MAX_SEARCH_TOTAL_MATCHES } from "../../services/projectSearch";
  import { relativePathFromRoot } from "../../services/workspaceTraversal";
  import {
    isNativeSearchAvailable,
    searchWorkspaceNative,
  } from "../../services/nativeWorkspaceSearch";
  import { listWorkspaceFilesNative } from "../../services/nativeWorkspaceListing";
  import {
    collectUnsavedWorkspaceDocuments,
    replaceInOpenDocument,
  } from "../../services/unsavedDocuments";
  import { appState } from "../../state/appState";
  import { getContextSnapshotById } from "../../state/appState/contextHelpers";
  import { escapeRegexForSearch } from "../../editor/searchQuery";
  import { onDestroy, onMount, untrack } from "svelte";
  import {
    DEFAULT_PROJECT_SEARCH_LAYOUT,
    readProjectSearchLayout,
    writeProjectSearchLayout,
    type ProjectSearchDock,
  } from "../../services/projectSearchPrefs";

  interface Props {
    activeWorkspaceRoot: string | null;
    activeDocumentMarkdownViewMode: "edit" | "split" | "preview" | undefined;
    activeNativeSessionId: string | null;
    activeMessages: readonly import("../../domain/contracts").ChatMessage[];
    /** OpenCode session ids already opened as agent tabs (sidebar index). */
    openSessionIds: ReadonlySet<string>;
    editorLayoutActivePaneId: string;
    currentWindowId: string;
    workspaceRoots: string[];
    quickOpenCatalogSnapshot: import("../../services/workspaceFileCatalog").WorkspaceFileCatalogSnapshot;
    quickOpenRecencyInputs: {
      openPaths: string[];
      recentPaths: readonly string[];
    };
    commandPaletteEntries: import("../../commands/catalog").PaletteCommandEntry[];
    markdownSnippets: import("../../domain/snippets").ResolvedMarkdownSnippet[];
    notify: (message: string) => void;
    runCommand: (commandId: AppCommandId) => void;
    setMarkdownViewMode: (mode: "edit" | "split" | "preview") => void;
    openAndActivatePath: (path: string) => Promise<unknown>;
    getWorkspaceFileCatalogRegistry: () => import("../../services/workspaceFileCatalogRegistry").WorkspaceFileCatalogRegistry;
    getEditorWorkbench: () => import("../../editor/editorWorkbenchRuntime").EditorWorkbenchRuntime;
    getEditorTools: () => import("../../editor/editorToolController").EditorToolController;
  }

  let {
    activeWorkspaceRoot,
    activeDocumentMarkdownViewMode,
    activeNativeSessionId,
    activeMessages,
    openSessionIds,
    editorLayoutActivePaneId,
    currentWindowId,
    workspaceRoots,
    quickOpenCatalogSnapshot,
    quickOpenRecencyInputs,
    commandPaletteEntries,
    markdownSnippets,
    notify,
    runCommand,
    setMarkdownViewMode,
    openAndActivatePath,
    getWorkspaceFileCatalogRegistry,
    getEditorWorkbench,
    getEditorTools,
  }: Props = $props();

  // -------------------------------------------------------------------------
  // Picker open + query state (was +page.svelte:387-411)
  // -------------------------------------------------------------------------
  let quickOpenOpen = $state(false);
  let quickOpenQuery = $state("");
  let quickOpenOpenerPaneId = $state<string | null>(null);

  let workspaceSwitcherOpen = $state(false);
  let workspaceSwitcherComponent = $state<ReturnType<typeof loadLazyPicker> | null>(null);
  let commandPaletteOpen = $state(false);
  let commandPaletteQuery = $state("");

  let headingJumpOpen = $state(false);
  let headingJumpQuery = $state("");

  let bookmarkListOpen = $state(false);
  let bookmarkListQuery = $state("");

  let snippetInsertOpen = $state(false);
  let snippetInsertQuery = $state("");
  let snippetInsertHostIdentity = $state<EditorHostIdentity | null>(null);

  // -------------------------------------------------------------------------
  // Project search state (was +page.svelte:167-192)
  // -------------------------------------------------------------------------
  let projectSearchOpen = $state(false);
  let projectSearchHeightPx = $state(DEFAULT_CONSOLE_HEIGHT_PX);
  let projectSearchDock = $state<ProjectSearchDock>(DEFAULT_PROJECT_SEARCH_LAYOUT.dock);
  let projectSearchWidthPx = $state(DEFAULT_PROJECT_SEARCH_LAYOUT.widthPx);
  /** Set once the user changes the layout, so a late prefs read cannot undo it. */
  let projectSearchLayoutTouched = false;
  let projectSearchFocusReplace = $state(false);
  let projectSearchQuery = $state("");
  let projectSearchReplace = $state("");
  let projectSearchCaseSensitive = $state(false);
  let projectSearchWholeWord = $state(false);
  let projectSearchRegex = $state(false);
  const projectSearchQueryError = $derived(
    computeProjectSearchQueryError(projectSearchQuery, projectSearchRegex),
  );
  let projectSearchFilters = $state<ProjectSearchFilters>({
    include: "",
    exclude: "",
    useIgnoreFiles: true,
  });
  let projectSearchResults = $state<ProjectSearchResult[]>([]);
  let projectSearchRunning = $state(false);
  let projectSearchStatus = $state("");
  let projectSearchNonce = $state(0);
  /** Monotonic generation to cancel in-flight searches. */
  let projectSearchGeneration = $state(0);
  /** Pending search-as-you-type run (imperative timer, not reactive state). */
  let projectSearchDebounce: ReturnType<typeof setTimeout> | null = null;
  /** Typing pause before the workspace is searched (VS Code uses ~300 ms). */
  const PROJECT_SEARCH_TYPE_DELAY_MS = 350;

  // -------------------------------------------------------------------------
  // Session list panel state (was +page.svelte:344-353)
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Add-multiple workspaces modal state (was +page.svelte:201-206)
  // -------------------------------------------------------------------------
  let addMultipleOpen = $state(false);
  let addMultipleLoading = $state(false);
  let addMultipleError = $state<string | null>(null);
  let addMultipleParentPath = $state<string | null>(null);
  let addMultipleEntries = $state<
    ReadonlyArray<{ path: string; name: string; exists: boolean }>
  >([]);
  let addMultipleSelected = $state<Set<string>>(new Set());

  // -------------------------------------------------------------------------
  // Session timeline dialog state (was +page.svelte:379-380)
  // -------------------------------------------------------------------------
  let timelineOpen = $state(false);
  let timelineSearch = $state("");

  // -------------------------------------------------------------------------
  // Picker derived rankings (was +page.svelte:451-462, 608-673)
  // -------------------------------------------------------------------------
  /** `name:line[:column]` — the location applies to whichever file is picked. */
  const quickOpenParsedQuery = $derived(parseQuickOpenQuery(quickOpenQuery));
  const quickOpenResults = $derived(
    quickOpenOpen
      ? rankFiles(quickOpenCatalogSnapshot, quickOpenParsedQuery.text, quickOpenRecencyInputs)
      : {
          matches: [],
          totalMatches: 0,
          scannedCount: 0,
          status: "idle" as const,
          truncated: false,
        },
  );
  const commandPaletteResults = $derived(
    commandPaletteOpen
      ? rankCommands(commandPaletteEntries, commandPaletteQuery)
      : { matches: [], totalMatches: 0, scannedCount: 0, truncated: false },
  );

  /**
   * M7.1 / M7.2 pickers read from the live editor host queries. Host queries
   * are not Svelte-reactive, so while a picker is open we refresh on a short
   * interval (mirrors the MarkdownOutlinePanel polling approach). 500 ms matches
   * the outline panel and avoids re-ranking the whole heading list five times a
   * second (the previous 200 ms tick) while a picker is open.
   */
  let landmarkPickerTick = $state(0);
  $effect(() => {
    if (!headingJumpOpen && !bookmarkListOpen) {
      return;
    }
    const interval = setInterval(() => {
      landmarkPickerTick += 1;
    }, 500);
    return () => clearInterval(interval);
  });

  const headingJumpHeadings = $derived.by((): MarkdownHeadingSnapshot[] => {
    void landmarkPickerTick;
    if (!headingJumpOpen) {
      return [];
    }
    const host = getEditorWorkbench().getActiveHost();
    if (!host) {
      return [];
    }
    const result = host.queries.markdown.getHeadings();
    return result.ok ? result.value : [];
  });

  const headingJumpCursorPos = $derived.by((): number => {
    void landmarkPickerTick;
    const host = getEditorWorkbench().getActiveHost();
    if (!host) {
      return 0;
    }
    const selection = host.queries.selection.getSelection();
    return selection.ok ? selection.value.head : 0;
  });

  const headingJumpResults = $derived(
    rankHeadings(headingJumpHeadings, headingJumpQuery, headingJumpCursorPos),
  );

  const bookmarkListSnapshots = $derived.by((): EditorBookmarkSnapshot[] => {
    void landmarkPickerTick;
    if (!bookmarkListOpen) {
      return [];
    }
    const host = getEditorWorkbench().getActiveHost();
    if (!host) {
      return [];
    }
    const result = host.queries.bookmarks.list();
    return result.ok ? result.value : [];
  });

  const snippetInsertResults = $derived(
    rankSnippets(markdownSnippets, snippetInsertQuery),
  );


  // -------------------------------------------------------------------------
  // Handler factory (delegates state setters back into local $state)
  // -------------------------------------------------------------------------
  const handlers = createOverlayHostHandlers({
    notify: (message) => notify(message),
    getActiveWorkspaceRoot: () => activeWorkspaceRoot,
    getCurrentWindowId: () => currentWindowId,
    getEditorLayoutActivePaneId: () => editorLayoutActivePaneId,
    getEditorWorkbench: () => getEditorWorkbench(),
    getEditorTools: () => getEditorTools(),
    getWorkspaceFileCatalogRegistry: () => getWorkspaceFileCatalogRegistry(),
    getActiveDocumentMarkdownViewMode: () => activeDocumentMarkdownViewMode,
    setMarkdownViewMode: (mode) => setMarkdownViewMode(mode),
    openAndActivatePath: (path) => openAndActivatePath(path),
    searchWorkspaceNative: isNativeSearchAvailable() ? searchWorkspaceNative : undefined,
    listCatalogFiles: isNativeSearchAvailable() ? listWorkspaceFilesNative : undefined,
    getUnsavedDocuments: (root) => collectUnsavedWorkspaceDocuments(appState.getSnapshot(), root),
    replaceInOpenDocument: (contextId, documentId, query, scope) =>
      replaceInOpenDocument(contextId, documentId, query, {
        getHost: (ctx, docId) => getEditorWorkbench().getHostForDocument(ctx, docId),
        getContent: (ctx, docId) =>
          getContextSnapshotById(appState.getSnapshot(), ctx)
            ?.documents.find((document) => document.id === docId)?.content ?? null,
        setContent: (ctx, docId, content) => appState.setDocumentContentForContext(ctx, docId, content),
      }, scope),
    getProjectSearchResults: () => projectSearchResults,
    setProjectSearchResults: (results) => {
      projectSearchResults = results;
    },
    setProjectSearchStatus: (status) => {
      projectSearchStatus = status;
    },
    setProjectSearchRunning: (running) => {
      projectSearchRunning = running;
    },
    bumpProjectSearchGeneration: () => {
      projectSearchGeneration += 1;
      return projectSearchGeneration;
    },
    getProjectSearchGeneration: () => projectSearchGeneration,
    setAddMultipleOpen: (open) => {
      addMultipleOpen = open;
    },
    setAddMultipleLoading: (loading) => {
      addMultipleLoading = loading;
    },
    setAddMultipleError: (error) => {
      addMultipleError = error;
    },
    setAddMultipleParentPath: (path) => {
      addMultipleParentPath = path;
    },
    setAddMultipleEntries: (entries) => {
      addMultipleEntries = entries;
    },
    setAddMultipleSelected: (selected) => {
      addMultipleSelected = selected;
    },
    getWorkspaceRoots: () => workspaceRoots,
    getQuickOpenOpenerPaneId: () => quickOpenOpenerPaneId,
    setQuickOpenOpen: (open) => {
      quickOpenOpen = open;
    },
    getSnippetInsertHostIdentity: () => snippetInsertHostIdentity,
    setSnippetInsertOpen: (open) => {
      snippetInsertOpen = open;
    },
    setSnippetInsertHostIdentity: (identity) => {
      snippetInsertHostIdentity = identity;
    },
    setHeadingJumpOpen: (open) => {
      headingJumpOpen = open;
    },
    setBookmarkListOpen: (open) => {
      bookmarkListOpen = open;
    },
  });

  // -------------------------------------------------------------------------
  // Local UI helpers (close handlers, etc.) — kept here because they read /
  // write multiple $state fields at once.
  // -------------------------------------------------------------------------
  function closeQuickOpen(): void {
    quickOpenOpen = false;
  }
  function closeCommandPalette(): void {
    commandPaletteOpen = false;
  }
  function closeHeadingJump(): void {
    headingJumpOpen = false;
  }
  function closeBookmarkList(): void {
    bookmarkListOpen = false;
  }
  function closeSnippetInsert(): void {
    snippetInsertOpen = false;
    snippetInsertHostIdentity = null;
  }

  /** Build the unified project-search query state from the local fields. */
  function projectSearchQueryState(): ProjectSearchQueryState {
    return {
      text: projectSearchQuery,
      replacement: projectSearchReplace,
      caseSensitive: projectSearchCaseSensitive,
      wholeWord: projectSearchWholeWord,
      regex: projectSearchRegex,
      include: projectSearchFilters.include,
      exclude: projectSearchFilters.exclude,
      useIgnoreFiles: projectSearchFilters.useIgnoreFiles,
    };
  }

  onDestroy(() => cancelProjectSearchDebounce());

  function cancelProjectSearchDebounce(): void {
    if (projectSearchDebounce) {
      clearTimeout(projectSearchDebounce);
      projectSearchDebounce = null;
    }
  }

  /**
   * Cancel any in-flight run and start a new one after `delayMs` (0 = now).
   * Blank or invalid queries just clear the results.
   */
  function scheduleProjectSearch(delayMs: number): void {
    cancelProjectSearchDebounce();
    projectSearchGeneration += 1;
    projectSearchRunning = false;
    if (!projectSearchQuery || projectSearchQueryError) {
      projectSearchResults = [];
      projectSearchStatus = "";
      return;
    }
    const start = () => {
      projectSearchDebounce = null;
      void handlers.runProjectSearch(projectSearchQueryState());
    };
    if (delayMs <= 0) {
      start();
    } else {
      projectSearchDebounce = setTimeout(start, delayMs);
    }
  }

  /**
   * Seed Find in Project from a non-empty single-line editor selection, as
   * editors do; escaped when regex mode is on so it still matches literally.
   * Returns true when the query changed.
   */
  function seedProjectSearchFromSelection(): boolean {
    const host = getEditorWorkbench().getActiveHost();
    const selection = host?.queries.selection.getSelection();
    if (!host || !selection?.ok || selection.value.empty) {
      return false;
    }
    const { from, to } = selection.value;
    if (to - from > 500) {
      return false;
    }
    const content = host.queries.document.getDocumentContent();
    if (!content.ok) {
      return false;
    }
    const text = content.value.slice(from, to);
    if (!text.trim() || text.includes("\n")) {
      return false;
    }
    const seed = projectSearchRegex ? escapeRegexForSearch(text) : text;
    if (seed === projectSearchQuery) {
      return false;
    }
    projectSearchQuery = seed;
    return true;
  }

  /**
   * Closing only stops a running scan: the query and the last results stay,
   * so reopening the panel (or toggling it to read the editor) does not
   * throw away a search.
   */
  function closeProjectSearch(): void {
    cancelProjectSearchDebounce();
    projectSearchOpen = false;
    if (projectSearchRunning) {
      projectSearchGeneration += 1;
      projectSearchRunning = false;
      projectSearchStatus = "Stopped.";
    }
  }

  // Restore where the panel was docked and how large it was.
  onMount(() => {
    void readProjectSearchLayout().then((layout) => {
      if (projectSearchLayoutTouched) return;
      projectSearchDock = layout.dock;
      projectSearchHeightPx = layout.heightPx;
      projectSearchWidthPx = layout.widthPx;
    });
  });

  /** Save the panel layout (dock, height, width) after a resize or a dock change. */
  function persistProjectSearchHeightNow(): void {
    projectSearchLayoutTouched = true;
    void writeProjectSearchLayout({
      dock: projectSearchDock,
      heightPx: projectSearchHeightPx,
      widthPx: projectSearchWidthPx,
    }).catch(() => {});
  }

  function refreshQuickOpenCatalog(): void {
    getWorkspaceFileCatalogRegistry().refresh();
  }

  function ensureActiveCatalogReady(): void {
    getWorkspaceFileCatalogRegistry().ensureReady();
  }

  // -------------------------------------------------------------------------
  // Cross-overlay close-others coordinator.
  //
  // Pre-refactor the openPicker handlers in +page.svelte each had their own
  // inline "close the other pickers" block. The matrix is extracted into a
  // pure-logic coordinator (overlayCoordinator.ts) so it is unit-testable
  // without mounting the component.
  // -------------------------------------------------------------------------
  const coordinator = createOverlayCoordinator({
    getState: () => ({
      quickOpenOpen,
      commandPaletteOpen,
      workspaceSwitcherOpen,
      headingJumpOpen,
      bookmarkListOpen,
      snippetInsertOpen,
      projectSearchOpen,
      addMultipleOpen,
      timelineOpen,
    }),
    patch: (p) => {
      if (p.quickOpenOpen !== undefined) quickOpenOpen = p.quickOpenOpen;
      if (p.workspaceSwitcherOpen !== undefined) workspaceSwitcherOpen = p.workspaceSwitcherOpen;
      if (p.commandPaletteOpen !== undefined) commandPaletteOpen = p.commandPaletteOpen;
      if (p.headingJumpOpen !== undefined) headingJumpOpen = p.headingJumpOpen;
      if (p.bookmarkListOpen !== undefined) bookmarkListOpen = p.bookmarkListOpen;
      if (p.snippetInsertOpen !== undefined) {
        if (p.snippetInsertOpen) {
          snippetInsertOpen = true;
        } else {
          closeSnippetInsert();
        }
      }
      if (p.projectSearchOpen !== undefined) projectSearchOpen = p.projectSearchOpen;
      if (p.addMultipleOpen !== undefined) addMultipleOpen = p.addMultipleOpen;
      if (p.timelineOpen !== undefined) timelineOpen = p.timelineOpen;
    },
    clearSnippetInsertHostIdentity: () => {
      snippetInsertHostIdentity = null;
    },
  });

  /**
   * The pickers that close the editor inline-tools when they open. Mirrors
   * the pre-refactor openHeadingJump/openBookmarkList/openSnippetInsert/
   * openCommandPalette calls to `editorTools.close({ restoreFocus: false })`.
   * (openQuickOpen did NOT close editor tools pre-refactor — preserved.)
   */
  function maybeCloseEditorTools(kind: OverlayKind): void {
    if (!coordinator.shouldCloseEditorTools(kind)) {
      return;
    }
    getEditorTools().close({ restoreFocus: false });
  }

  // -------------------------------------------------------------------------
  // Imperative API (captured by the parent via bind:this)
  // -------------------------------------------------------------------------
  function isAnyOverlayOpen(): boolean {
    return coordinator.isAnyOverlayOpen();
  }

  /**
   * Modal overlays only (H30) — excludes the persistent Find-in-Project panel
   * and the transient workspace context menu. This is what the key-routing
   * layer consults, so global shortcuts keep working while those are visible.
   */
  function isModalOverlayOpen(): boolean {
    return coordinator.isModalOverlayOpen();
  }

  /**
   * Reactive mirror of {@link isAnyOverlayOpen} for parent `$effect`s. Reading
   * the exported `$derived` via `bind:this` establishes a proper dependency;
   * calling the imperative API from an effect and discarding the boolean does
   * not reliably re-run when overlay state flips.
   */
  const anyOverlayOpen = $derived(
      addMultipleOpen ||
      projectSearchOpen ||
      timelineOpen ||
      quickOpenOpen ||
      commandPaletteOpen ||
      workspaceSwitcherOpen ||
      headingJumpOpen ||
      bookmarkListOpen ||
      snippetInsertOpen,
  );

  function openOverlay(kind: OverlayKind, options?: OpenOverlayOptions): void {
    switch (kind) {
      case "workspaceSwitcher":
        coordinator.closeOtherPickers('workspaceSwitcher');
        maybeCloseEditorTools('workspaceSwitcher');
        workspaceSwitcherComponent ??= loadLazyPicker('workspace-switcher', () => import('../WorkspaceSwitcherPicker.svelte'));
        workspaceSwitcherOpen = true;
        break;
      case "quickOpen":
        coordinator.closeOtherPickers("quickOpen");
        quickOpenOpenerPaneId = editorLayoutActivePaneId;
        ensureActiveCatalogReady();
        quickOpenOpen = true;
        break;
      case "commandPalette":
        coordinator.closeOtherPickers("commandPalette");
        maybeCloseEditorTools("commandPalette");
        commandPaletteQuery = "";
        commandPaletteOpen = true;
        break;
      case "headingJump":
        coordinator.closeOtherPickers("headingJump");
        maybeCloseEditorTools("headingJump");
        headingJumpQuery = "";
        headingJumpOpen = true;
        break;
      case "bookmarkList":
        coordinator.closeOtherPickers("bookmarkList");
        maybeCloseEditorTools("bookmarkList");
        bookmarkListQuery = "";
        bookmarkListOpen = true;
        break;
      case "snippetInsert": {
        coordinator.closeOtherPickers("snippetInsert");
        maybeCloseEditorTools("snippetInsert");
        const host = getEditorWorkbench().getActiveHost();
        snippetInsertHostIdentity = host ? { ...host.identity } : null;
        snippetInsertQuery = "";
        snippetInsertOpen = true;
        break;
      }
      case "projectSearch":
        // Close modal pickers so Find-in-Project does not open behind them (F75).
        coordinator.closeOtherPickers("projectSearch");
        ensureActiveCatalogReady();
        projectSearchOpen = true;
        projectSearchFocusReplace = options?.focusReplace ?? false;
        projectSearchNonce += 1;
        {
          // "Find in Folder" scopes the search to that folder.
          let filtersChanged = false;
          if (options?.includeFolder !== undefined && activeWorkspaceRoot) {
            const relative = relativePathFromRoot(options.includeFolder, activeWorkspaceRoot);
            const include = relative ? `./${relative}` : "";
            filtersChanged = include !== projectSearchFilters.include;
            projectSearchFilters = { ...projectSearchFilters, include };
          }
          const seeded = seedProjectSearchFromSelection();
          if (seeded || filtersChanged) {
            scheduleProjectSearch(0);
          }
        }
        break;
      case "addMultiple":
        void handlers.openAddMultipleWorkspaces();
        break;
      case "timeline":
        timelineOpen = true;
        break;
    }
  }

  function closeOverlay(kind: OverlayKind): void {
    switch (kind) {
      case "workspaceSwitcher":
        workspaceSwitcherOpen = false;
        break;
      case "quickOpen":
        quickOpenOpen = false;
        break;
      case "commandPalette":
        commandPaletteOpen = false;
        break;
      case "headingJump":
        headingJumpOpen = false;
        break;
      case "bookmarkList":
        bookmarkListOpen = false;
        break;
      case "snippetInsert":
        closeSnippetInsert();
        break;
      case "projectSearch":
        closeProjectSearch();
        break;
      case "addMultiple":
        handlers.cancelAddMultiple();
        break;
      case "timeline":
        timelineOpen = false;
        break;
    }
  }

  /**
   * Mirrors the pre-refactor workspace-switch picker-clear block at
   * +page.svelte:1553-1575. The catalog-retargeting half stayed on the page
   * (it depends on retained snapshot state + the catalog/registry singletons);
   * this method handles ONLY the picker-close + project-search-cancel half.
   *
   * Project search stays open but its in-flight search is cancelled and its
   * results/status/running flags are cleared (pre-refactor behavior).
   */
  function closeAllOnWorkspaceSwitch(): void {
    coordinator.closeAllOnWorkspaceSwitch();
    // M8 — cancel and clear project search on workspace switch so results
    // from the previous workspace never open after the switch.
    cancelProjectSearchDebounce();
    projectSearchGeneration += 1;
    projectSearchResults = [];
    projectSearchStatus = "";
    projectSearchRunning = false;
    // NOTE: sessionList / addMultiple / timeline are
    // intentionally NOT closed here — pre-existing behavior pinned by L14.
  }

  /**
   * Mirrors the pre-refactor markdown-only picker closer at +page.svelte:1581-
   * 1591. Asymmetric with closeAllOnWorkspaceSwitch: bookmarkList is NOT
   * closed here (pre-existing behavior — bookmarks exist for any document).
   */
  function closeMarkdownOnlyPickers(language: string | undefined): void {
    coordinator.closeMarkdownOnlyPickers(language);
  }

  const api: OverlayHostApi = {
    isAnyOverlayOpen,
    isModalOverlayOpen,
    openOverlay,
    closeOverlay,
    closeAllOnWorkspaceSwitch,
    closeMarkdownOnlyPickers,
    refreshQuickOpenCatalog,
  };

  // -------------------------------------------------------------------------
  // Exposed read snapshots for AppShell-rendered overlays (project search +
  // workspace context menu). The parent reads these via $derived on the
  // bound host instance and feeds them as AppShell props.
  // -------------------------------------------------------------------------
  const projectSearchPanelState = $derived<ProjectSearchPanelState>({
    open: projectSearchOpen,
    heightPx: projectSearchHeightPx,
    focusNonce: projectSearchNonce,
    focusReplace: projectSearchFocusReplace,
    query: projectSearchQuery,
    replaceValue: projectSearchReplace,
    caseSensitive: projectSearchCaseSensitive,
    wholeWord: projectSearchWholeWord,
    regex: projectSearchRegex,
    queryError: projectSearchQueryError,
    results: projectSearchResults,
    running: projectSearchRunning,
    status: projectSearchStatus,
    filters: projectSearchFilters,
    dock: projectSearchDock,
    widthPx: projectSearchWidthPx,
  });


  // -------------------------------------------------------------------------
  // Project-search handlers exposed upward so AppShellHost can wire the
  // AppShell-rendered ProjectSearchPanel's callbacks directly into the host.
  // (No event-bus back-channel — straight function refs through the exported
  // instance surface.)
  // -------------------------------------------------------------------------
  /** Search button / Enter: stop a running scan, otherwise search now. */
  async function runProjectSearch(): Promise<void> {
    cancelProjectSearchDebounce();
    if (projectSearchRunning) {
      projectSearchGeneration += 1;
      projectSearchRunning = false;
      projectSearchStatus = "Stopped. Press Enter to search again.";
      return;
    }
    await handlers.runProjectSearch(projectSearchQueryState());
  }
  async function replaceAllInProject(): Promise<void> {
    await handlers.replaceAllInProjectWithResults(
      projectSearchQueryState(),
      projectSearchResults,
      () => handlers.runProjectSearch(projectSearchQueryState()),
    );
  }
  // Replace preview: a dialog over the current result list.
  let replacePreviewOpen = $state(false);
  let replacePreviewPath = $state<string | null>(null);
  /** The query the preview was opened for (the list it shows came from it). */
  let replacePreviewQuery = $state<ProjectSearchQueryState | null>(null);

  function openReplacePreview(path?: string): void {
    if (projectSearchRunning || projectSearchResults.length === 0) {
      return;
    }
    if (totalMatchCount(projectSearchResults) >= MAX_SEARCH_TOTAL_MATCHES) {
      notify("Refine the search before replacing: the result limit was reached.");
      return;
    }
    replacePreviewQuery = projectSearchQueryState();
    replacePreviewPath = path ?? null;
    replacePreviewOpen = true;
  }

  function closeReplacePreview(): void {
    replacePreviewOpen = false;
    replacePreviewQuery = null;
  }

  async function applyReplacePreview(paths: string[]): Promise<void> {
    const state = replacePreviewQuery;
    closeReplacePreview();
    if (!state) return;
    const chosen = new Set(paths);
    await handlers.replaceAllInProjectWithResults(
      state,
      projectSearchResults.filter((result) => chosen.has(result.path)),
      () => handlers.runProjectSearch(projectSearchQueryState()),
      { confirm: false },
    );
  }

  // A different workspace or a new list makes the open preview stale.
  $effect(() => {
    void activeWorkspaceRoot;
    void projectSearchGeneration;
    untrack(() => {
      if (replacePreviewOpen) closeReplacePreview();
    });
  });

  const projectSearchReplaceActions: ProjectSearchReplaceActions = {
    preview: (path) => openReplacePreview(path),
    replace: (path, matchFrom) => {
      if (projectSearchRunning) return;
      void handlers.replaceInProjectSearchResult(projectSearchQueryState(), path, matchFrom);
    },
    dismiss: (path, matchFrom) => {
      if (projectSearchRunning) return;
      handlers.dismissProjectSearchResult(path, matchFrom);
    },
  };

  async function openProjectSearchResult(
    path: string,
    match: ProjectSearchResultTarget,
    options?: { focusEditor?: boolean },
  ): Promise<void> {
    await handlers.openProjectSearchResult(path, match, options);
  }
  /**
   * Search as you type: results update after a short pause instead of being
   * wiped on every keystroke until Enter is pressed.
   */
  function setProjectSearchQuery(value: string): void {
    if (value === projectSearchQuery) return;
    projectSearchQuery = value;
    scheduleProjectSearch(PROJECT_SEARCH_TYPE_DELAY_MS);
  }
  function setProjectSearchReplace(value: string): void {
    projectSearchReplace = value;
  }
  // Option toggles re-run the current query right away (they used to clear
  // the results and wait for Enter).
  function setProjectSearchCaseSensitive(value: boolean): void {
    projectSearchCaseSensitive = value;
    scheduleProjectSearch(0);
  }
  function setProjectSearchWholeWord(value: boolean): void {
    projectSearchWholeWord = value;
    scheduleProjectSearch(0);
  }
  function setProjectSearchRegex(value: boolean): void {
    projectSearchRegex = value;
    scheduleProjectSearch(0);
  }
  function setProjectSearchHeight(heightPx: number): void {
    projectSearchLayoutTouched = true;
    projectSearchHeightPx = heightPx;
  }
  function setProjectSearchWidth(widthPx: number): void {
    projectSearchLayoutTouched = true;
    projectSearchWidthPx = widthPx;
  }
  function setProjectSearchDock(dock: ProjectSearchDock): void {
    if (dock === projectSearchDock) return;
    projectSearchDock = dock;
    projectSearchNonce += 1;
    persistProjectSearchHeightNow();
  }
  /** Pattern edits wait for a typing pause; the ignore-files toggle runs now. */
  function setProjectSearchFilters(patch: Partial<ProjectSearchFilters>): void {
    const next = { ...projectSearchFilters, ...patch };
    if (
      next.include === projectSearchFilters.include
      && next.exclude === projectSearchFilters.exclude
      && next.useIgnoreFiles === projectSearchFilters.useIgnoreFiles
    ) {
      return;
    }
    const toggled = next.useIgnoreFiles !== projectSearchFilters.useIgnoreFiles;
    projectSearchFilters = next;
    scheduleProjectSearch(toggled ? 0 : PROJECT_SEARCH_TYPE_DELAY_MS);
  }

  export {
    api,
    anyOverlayOpen,
    projectSearchPanelState,
    persistProjectSearchHeightNow as persistProjectSearchHeight,
    runProjectSearch,
    replaceAllInProject,
    projectSearchReplaceActions,
    openProjectSearchResult,
    setProjectSearchQuery,
    setProjectSearchReplace,
    setProjectSearchCaseSensitive,
    setProjectSearchWholeWord,
    setProjectSearchRegex,
    setProjectSearchHeight,
    setProjectSearchFilters,
    setProjectSearchDock,
    setProjectSearchWidth,
  };

  function onCommandPaletteSelect(commandId: string): void {
    commandPaletteOpen = false;
    runCommand(commandId as AppCommandId);
  }
</script>

<!-- The 5 lazy pickers (were inside AppShell.svelte) -->
{#await loadLazyPicker("command-palette", () => import("../CommandPalettePicker.svelte")) then Cmp}
  <Cmp.default
    open={commandPaletteOpen}
    results={commandPaletteResults}
    onSelect={onCommandPaletteSelect}
    onClose={closeCommandPalette}
    onQueryInput={(value: string) => {
      commandPaletteQuery = value;
    }}
  />
{/await}

{#await loadLazyPicker("quick-open", () => import("../QuickOpenPicker.svelte")) then Cmp}
  <Cmp.default
    open={quickOpenOpen}
    results={quickOpenResults}
    onSelect={(path: string) => {
      void handlers.handleQuickOpenSelect(path, quickOpenParsedQuery);
    }}
    onClose={closeQuickOpen}
    onRefresh={refreshQuickOpenCatalog}
    onQueryInput={(value: string) => {
      quickOpenQuery = value;
    }}
  />
{/await}

{#await loadLazyPicker("heading-jump", () => import("../HeadingJumpPicker.svelte")) then Cmp}
  <Cmp.default
    open={headingJumpOpen}
    results={headingJumpResults}
    onSelect={handlers.handleHeadingJumpSelect}
    onClose={closeHeadingJump}
    onQueryInput={(value: string) => {
      headingJumpQuery = value;
    }}
  />
{/await}

{#await loadLazyPicker("bookmark-list", () => import("../BookmarkListPicker.svelte")) then Cmp}
  <Cmp.default
    open={bookmarkListOpen}
    bookmarks={bookmarkListSnapshots}
    onSelect={handlers.handleBookmarkListSelect}
    onClose={closeBookmarkList}
    onQueryInput={(value: string) => {
      bookmarkListQuery = value;
    }}
  />
{/await}

{#await loadLazyPicker("snippet-insert", () => import("../SnippetInsertPicker.svelte")) then Cmp}
  <Cmp.default
    open={snippetInsertOpen}
    results={snippetInsertResults}
    onSelect={handlers.handleSnippetInsertSelect}
    onClose={closeSnippetInsert}
    onQueryInput={(value: string) => {
      snippetInsertQuery = value;
    }}
  />
{/await}

<!-- The 3 conditionally-rendered dialogs (were inside AppShell.svelte) -->

<AddMultipleWorkspacesModal
  open={addMultipleOpen}
  loading={addMultipleLoading}
  errorMessage={addMultipleError}
  parentPath={addMultipleParentPath}
  entries={addMultipleEntries}
  selected={addMultipleSelected}
  onToggleEntry={(path, checked) => {
    addMultipleSelected = handlers.toggleAddMultipleEntry(path, checked, addMultipleSelected);
  }}
  onConfirm={() => {
    void handlers.confirmAddMultiple([...addMultipleSelected]);
  }}
  onCancel={handlers.cancelAddMultiple}
/>

<SessionTimelineDialog
  open={timelineOpen}
  messages={activeMessages}
  searchQuery={timelineSearch}
  onJumpToMessage={(messageId) => {
    // Dispatch a custom event the ChatMessageList can listen for to scroll
    // the target message into view. Best-effort: a no-op when no listener.
    window.dispatchEvent(
      new CustomEvent("specops:scroll-to-message", { detail: { messageId } }),
    );
  }}
  onClose={() => {
    timelineOpen = false;
  }}
  onSearchChange={(query) => {
    timelineSearch = query;
  }}
/>

<ProjectReplacePreviewDialog
  open={replacePreviewOpen}
  workspaceRoot={activeWorkspaceRoot}
  results={projectSearchResults}
  find={replacePreviewQuery?.text ?? ""}
  replacement={replacePreviewQuery?.replacement ?? ""}
  initialPath={replacePreviewPath}
  loadPlan={(result) => replacePreviewQuery
    ? handlers.loadReplacePlan(replacePreviewQuery, result)
    : Promise.resolve({ ok: false as const, reason: "The preview was closed." })}
  onApply={(paths) => void applyReplacePreview(paths)}
  onCancel={closeReplacePreview}
/>

{#if workspaceSwitcherComponent}
  {#await workspaceSwitcherComponent then Picker}
    <Picker.default open={workspaceSwitcherOpen} {currentWindowId} onClose={() => { workspaceSwitcherOpen = false; }} />
  {/await}
{/if}
