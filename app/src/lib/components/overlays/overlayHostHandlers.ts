import { addWorkspaceToWindow } from "../../services/addWorkspaceToWindow";
/**
 * Overlay host handler factories.
 *
 * Pure-logic handler bodies extracted from `+page.svelte` for the overlays now
 * owned by `OverlayHost.svelte`: project search (run / replace / open-result),
 * the per-picker select handlers, the session-list refresh flow, and the
 * add-multiple-workspaces modal flow. The component owns the `$state` and the
 * cross-overlay close-others coordination; this module owns the imperative
 * workflows that read that state and call back into setter hooks the component
 * provides.
 *
 * Mirrors the `createAppShellXxxHandlers(deps)` pattern shared across
 * `appShellPageHandlers.ts` / `appShellLayoutHandlers.ts` / etc.
 */

import { tick } from "svelte";
import type { EditorHostIdentity } from "../../types/editor";
import type { EditorToolController } from "../../editor/editorToolController";
import type { EditorWorkbenchRuntime } from "../../editor/editorWorkbenchRuntime";
import type { WorkspaceFileCatalogRegistry } from "../../services/workspaceFileCatalogRegistry";
import {
  compareSearchResultPaths,
  computeFileMatches,
  searchInProject,
  totalMatchCount,
  MAX_SEARCH_TOTAL_MATCHES,
  type ProjectSearchMatch,
  type ProjectSearchResult,
} from "../../services/projectSearch";
import {
  readProjectTextFile,
  replaceInProjectFile,
  REPLACE_SKIPPED_NO_MATCHES,
  REPLACE_SKIPPED_NOT_UTF8,
  REPLACE_SKIPPED_STALE,
} from "../../services/projectFileOps";
import {
  planFileReplace,
  replaceScopeFor,
  updateResultAfterReplace,
  type FileReplacePlan,
  type TextChange,
} from "../../services/projectReplacePreview";
import { compileSearchGlobs } from "../../services/ignorePatterns";
import type { searchWorkspaceNative } from "../../services/nativeWorkspaceSearch";
import type { OpenDocumentReplaceOutcome, UnsavedDocument } from "../../services/unsavedDocuments";
import type { ContextId } from "../../domain/contracts";
import { isKnownBinaryPath } from "../../services/fileContentKind";
import { shouldSkipCatalogPath } from "../../services/workspaceFileCatalog";
import {
  enumerateCatalogWorkspaceFiles,
  relativePathFromRoot,
} from "../../services/workspaceTraversal";
import {
  createSearchQuery,
  validateSearchQuery,
  type ReplaceScope,
  type SearchQuery,
} from "../../editor/searchQuery";
import { requestConfirm } from "../../services/confirmDialogUi";
import { anchorFromElement } from "../../services/promptAnchor";
import {
  decideReplaceAllForPath,
  syncOpenDocumentAfterReplace as syncOpenDocumentAfterReplaceService,
} from "../../services/projectReplaceSync";
import { getErrorMessage } from "../../commands/commandErrors";
import {
  describeOpenActivePathResult,
  openActivePathInPane,
} from "../../services/openActivePath";
import { collectImmediateSubfolders } from "../../services/workspaceSubfolders";
import { normalizePathForStorage, normalizePathSync } from "../../services/diskFingerprint";
import { openFolderDialog } from "../../services/fileSystem";
import { appState } from "../../state/appState";

/** Inputs shared by every project-search handler. */
export interface ProjectSearchQueryState {
  text: string;
  replacement: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  /** "Files to include" globs (comma-separated). */
  include?: string;
  /** "Files to exclude" globs (comma-separated). */
  exclude?: string;
  /** Honour `.gitignore` / `.ignore` files (default true). */
  useIgnoreFiles?: boolean;
}

export interface OverlayHostHandlersDeps {
  notify: (message: string) => void;
  /** Active workspace root for search scoping + add-multiple de-dup. */
  getActiveWorkspaceRoot: () => string | null;
  /** Current window id (used by openActivePathInPane). */
  getCurrentWindowId: () => string;
  /** Active editor layout pane id — quick-open opens into this pane. */
  getEditorLayoutActivePaneId: () => string;
  /** The workbench runtime — picker reads host queries (headings, bookmarks). */
  getEditorWorkbench: () => EditorWorkbenchRuntime;
  /** Editor tool controller — used to close inline tools when pickers open. */
  getEditorTools: () => EditorToolController;
  /** Shared catalog registry — passed in from the page (which owns its lifecycle). */
  getWorkspaceFileCatalogRegistry: () => WorkspaceFileCatalogRegistry;
  /** Active document markdown view mode — pickers switch preview → edit. */
  getActiveDocumentMarkdownViewMode: () => "edit" | "split" | "preview" | undefined;
  /** Switch markdown view mode (delegates to layout handlers). */
  setMarkdownViewMode: (mode: "edit" | "split" | "preview") => void;
  /** Open a path through the gated open pipeline (project-search result jump). */
  openAndActivatePath: (path: string) => Promise<unknown>;
  /**
   * Native (Rust) workspace search, when running in the desktop app. Absent:
   * the JavaScript scan over the file catalog is used.
   */
  searchWorkspaceNative?: typeof searchWorkspaceNative;
  /**
   * Open documents with unsaved edits inside `root`: their editor text is
   * searched instead of the file on disk.
   */
  getUnsavedDocuments?: (root: string) => UnsavedDocument[];
  /** Replace inside an open document without saving it (`scope`: only some matches). */
  replaceInOpenDocument?: (
    contextId: ContextId,
    documentId: string,
    query: SearchQuery,
    scope?: ReplaceScope,
  ) => OpenDocumentReplaceOutcome;
  /** Workspace file listing for searches that include ignored files (default: JavaScript walk). */
  listCatalogFiles?: (
    root: string,
    options: { respectIgnoreFiles: boolean; isCancelled: () => boolean },
  ) => Promise<{ paths: string[]; partialErrors: string[] }>;

  // --- Project search setters ---
  /** The result list as currently shown (read after awaits). */
  getProjectSearchResults: () => ProjectSearchResult[];
  setProjectSearchResults: (results: ProjectSearchResult[]) => void;
  setProjectSearchStatus: (status: string) => void;
  setProjectSearchRunning: (running: boolean) => void;
  bumpProjectSearchGeneration: () => number;
  getProjectSearchGeneration: () => number;

  // --- Add-multiple setters ---
  setAddMultipleOpen: (open: boolean) => void;
  setAddMultipleLoading: (loading: boolean) => void;
  setAddMultipleError: (error: string | null) => void;
  setAddMultipleParentPath: (path: string | null) => void;
  setAddMultipleEntries: (
    entries: ReadonlyArray<{ path: string; name: string; exists: boolean }>,
  ) => void;
  setAddMultipleSelected: (selected: Set<string>) => void;
  /** Snapshot of all current workspaces (for add-multiple de-dup). */
  getWorkspaceRoots: () => string[];

  // --- Quick open ---
  /** Captured pane id at invocation; picker opens the file into this pane. */
  getQuickOpenOpenerPaneId: () => string | null;
  setQuickOpenOpen: (open: boolean) => void;

  // --- Snippet insert ---
  /** Snippet insert captures host identity at invocation for stale-pane guard. */
  getSnippetInsertHostIdentity: () => EditorHostIdentity | null;
  setSnippetInsertOpen: (open: boolean) => void;
  setSnippetInsertHostIdentity: (identity: EditorHostIdentity | null) => void;

  // --- Heading / bookmark ---
  setHeadingJumpOpen: (open: boolean) => void;
  setBookmarkListOpen: (open: boolean) => void;
}

/**
 * Apply "files to include / exclude" to absolute paths, or null when neither
 * field has a pattern (nothing filtered).
 */
export function filterSearchPaths(
  paths: readonly string[],
  root: string,
  state: Pick<ProjectSearchQueryState, "include" | "exclude">,
): string[] | null {
  const include = compileSearchGlobs(state.include ?? "");
  const exclude = compileSearchGlobs(state.exclude ?? "");
  if (!include && !exclude) {
    return null;
  }
  return paths.filter((path) => {
    const relative = relativePathFromRoot(path, root);
    return (!include || include(relative)) && (!exclude || !exclude(relative));
  });
}

/** Minimum delay between streamed result-list updates during a scan. */
const PUBLISH_INTERVAL_MS = 150;

/** What replacing in one listed file did. */
type FileReplaceOutcome =
  | { kind: "replaced"; count: number; unsaved: boolean; content: string; changes: TextChange[] }
  | { kind: "stale" }
  | { kind: "no-matches" }
  | { kind: "not-utf8" }
  | { kind: "skipped-dirty" }
  | { kind: "failed"; reason: string };

/** A file's replace preview, or why it cannot be shown. */
export type ReplacePlanLoad =
  | { ok: true; plan: FileReplacePlan; unsaved: boolean }
  | { ok: false; reason: string };

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function createOverlayHostHandlers(deps: OverlayHostHandlersDeps) {
  // -----------------------------------------------------------------------
  // Project search
  // -----------------------------------------------------------------------

  function buildProjectSearchQuery(state: ProjectSearchQueryState): SearchQuery {
    return createSearchQuery({
      text: state.text,
      replacement: state.replacement,
      caseSensitive: state.caseSensitive,
      wholeWord: state.wholeWord,
      regexp: state.regex,
    });
  }

  /**
   * Results stream in as files finish (completion order), re-sorted and
   * published at most every PUBLISH_INTERVAL_MS so a broad query does not
   * re-render the list per file. The first hit shows immediately.
   */
  function createResultStream(isCurrent: () => boolean) {
    const streamed: ProjectSearchResult[] = [];
    let matches = 0;
    let scanned = 0;
    let total: number | null = null;
    let lastProgress = 0;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    const label = () => {
      const found = matches > 0
        ? ` · ${matches} result${matches === 1 ? "" : "s"} in ${streamed.length} file${streamed.length === 1 ? "" : "s"}`
        : "";
      return `Searching… ${scanned}${total === null ? "" : `/${total}`} files${found}`;
    };
    const publish = () => {
      publishTimer = undefined;
      if (!isCurrent()) return;
      deps.setProjectSearchResults([...streamed].sort(compareSearchResultPaths));
      deps.setProjectSearchStatus(label());
    };
    return {
      setTotal(value: number | null) {
        total = value;
      },
      showStart() {
        deps.setProjectSearchStatus(label());
      },
      progress(scannedFiles: number) {
        scanned = scannedFiles;
        if (scanned % 200 === 0 || Date.now() - lastProgress > 100) {
          lastProgress = Date.now();
          deps.setProjectSearchStatus(label());
        }
      },
      add(result: ProjectSearchResult) {
        if (!isCurrent()) return;
        streamed.push(result);
        matches += result.matches.length;
        if (publishTimer === undefined) {
          publishTimer = setTimeout(publish, streamed.length === 1 ? 0 : PUBLISH_INTERVAL_MS);
        }
      },
      dispose() {
        clearTimeout(publishTimer);
        publishTimer = undefined;
      },
    };
  }

  function finalStatus(summary: {
    results: readonly ProjectSearchResult[];
    scannedFiles: number;
    truncated?: boolean;
    unreadableFiles: number;
    skippedLarge?: number;
    filtered: boolean;
    unreadableFolders?: number;
    elapsedMs?: number;
  }): string {
    const files = summary.results.length;
    const matches = totalMatchCount(summary.results);
    const filterSuffix = summary.filtered ? " (filtered)" : "";
    const unreadableSuffix =
      summary.unreadableFiles > 0 ? `, ${summary.unreadableFiles} unreadable` : "";
    const largeSuffix = summary.skippedLarge ? `, ${summary.skippedLarge} over 4 MB skipped` : "";
    const directorySuffix = summary.unreadableFolders
      ? `, ${summary.unreadableFolders} folders unreadable` : "";
    const unsavedFiles = summary.results.filter((result) => result.unsaved).length;
    const resultNotes = [
      ...(unsavedFiles > 0 ? [`${unsavedFiles} unsaved`] : []),
      ...(summary.filtered ? ["filtered"] : []),
    ];
    const resultNotesSuffix = resultNotes.length > 0 ? ` (${resultNotes.join(", ")})` : "";
    const timeSuffix = summary.elapsedMs !== undefined
      ? ` · ${(summary.elapsedMs / 1000).toFixed(summary.elapsedMs < 10_000 ? 2 : 1)} s` : "";
    return matches === 0
      ? `No results in ${summary.scannedFiles} file${summary.scannedFiles === 1 ? "" : "s"}${filterSuffix}${unreadableSuffix}${largeSuffix}${directorySuffix}${timeSuffix}`
      : `${matches} result${matches === 1 ? "" : "s"} in ${files} file${files === 1 ? "" : "s"}${resultNotesSuffix}${
          summary.truncated ? " (limit reached — refine the search to see all matches)" : ""
        }${unreadableSuffix}${largeSuffix}${directorySuffix}${timeSuffix}`;
  }

  /**
   * Search open documents with unsaved edits in their editor text. `keys`
   * holds every such file the search covers (normalized), matching or not,
   * so their stale disk copies are left out of the scan results.
   */
  function searchUnsavedDocuments(
    root: string,
    query: SearchQuery,
    state: ProjectSearchQueryState,
  ): { results: ProjectSearchResult[]; keys: Set<string> } {
    const keys = new Set<string>();
    const results: ProjectSearchResult[] = [];
    const documents = deps.getUnsavedDocuments?.(root) ?? [];
    if (documents.length === 0) {
      return { results, keys };
    }
    const include = compileSearchGlobs(state.include ?? "");
    const exclude = compileSearchGlobs(state.exclude ?? "");
    for (const document of documents) {
      const key = normalizePathSync(document.path);
      const relative = relativePathFromRoot(document.path, root);
      if ((include && !include(relative)) || (exclude && exclude(relative))) continue;
      if (shouldSkipCatalogPath(root, key) || isKnownBinaryPath(document.path)) continue;
      keys.add(key);
      const matches = computeFileMatches(document.content, query);
      if (matches.length > 0) {
        results.push({ path: normalizePathForStorage(document.path), matches, unsaved: true });
      }
    }
    return { results, keys };
  }

  async function runProjectSearch(state: ProjectSearchQueryState): Promise<void> {
    const generation = deps.bumpProjectSearchGeneration();
    dismissedMatches = 0;
    deps.setProjectSearchRunning(false);
    deps.setProjectSearchResults([]);
    const root = deps.getActiveWorkspaceRoot();
    const query = buildProjectSearchQuery(state);
    const validation = validateSearchQuery(query);
    if (!root) {
      deps.setProjectSearchResults([]);
      deps.setProjectSearchStatus("Open a workspace to search.");
      return;
    }
    if (!validation.ok) {
      deps.setProjectSearchResults([]);
      deps.setProjectSearchStatus(validation.reason);
      return;
    }
    deps.setProjectSearchRunning(true);
    deps.setProjectSearchStatus("Preparing workspace files…");
    const isCurrent = () => generation === deps.getProjectSearchGeneration()
      && root === deps.getActiveWorkspaceRoot();
    let catalogTimer: ReturnType<typeof setTimeout> | undefined;
    const stream = createResultStream(isCurrent);
    try {
      // Unsaved editor text first; the disk copies of those files are dropped.
      const unsaved = searchUnsavedDocuments(root, query, state);
      const isOnDiskOnly = (path: string) => !unsaved.keys.has(normalizePathSync(path));
      const withUnsaved = (results: readonly ProjectSearchResult[]) =>
        [...results.filter((result) => isOnDiskOnly(result.path)), ...unsaved.results]
          .sort(compareSearchResultPaths);
      for (const result of unsaved.results) stream.add(result);

      // Native engine first: it walks the workspace itself (no catalog wait)
      // and searches in parallel. Patterns it cannot express fall through to
      // the JavaScript scan below.
      if (deps.searchWorkspaceNative) {
        stream.showStart();
        const native = await deps.searchWorkspaceNative(root, query, {
          include: state.include,
          exclude: state.exclude,
          useIgnoreFiles: state.useIgnoreFiles,
          isCancelled: () => !isCurrent(),
          onFileResult: (result) => {
            if (isOnDiskOnly(result.path)) stream.add(result);
          },
          onProgress: (scannedFiles) => {
            if (isCurrent()) stream.progress(scannedFiles);
          },
        });
        stream.dispose();
        if (!isCurrent()) return;
        if (native.kind === "done") {
          const results = withUnsaved(native.results);
          deps.setProjectSearchResults(results);
          deps.setProjectSearchStatus(finalStatus({
            ...native,
            results,
            filtered: Boolean(compileSearchGlobs(state.include ?? "") || compileSearchGlobs(state.exclude ?? "")),
          }));
          return;
        }
      }

      const registry = deps.getWorkspaceFileCatalogRegistry();
      const catalog = registry.getActive();
      registry.ensureReady();
      await Promise.race([
        registry.waitForReady(),
        new Promise<never>((_, reject) => {
          catalogTimer = setTimeout(() => reject(new Error("File listing timed out. Retry the search.")), 30_000);
        }),
      ]);
      clearTimeout(catalogTimer);
      if (!isCurrent()) return;
      const snapshot = catalog?.getSnapshot();
      if (snapshot?.status === "error") {
        throw new Error(snapshot.errorMessage ?? "Could not list workspace files.");
      }
      // Capture entries rather than asking the active registry again after an await.
      // A watcher may already have started rebuilding this same catalog.
      let paths = snapshot?.entries.map(entry => entry.absolutePath);
      let unreadableFolders = snapshot?.partialErrors.length ?? 0;
      if (state.useIgnoreFiles === false) {
        // The catalog leaves ignored files out; list the workspace again
        // without ignore files for this search only.
        deps.setProjectSearchStatus("Listing files, including ignored ones…");
        const listing = await (deps.listCatalogFiles ?? enumerateCatalogWorkspaceFiles)(root, {
          respectIgnoreFiles: false,
          isCancelled: () => !isCurrent(),
        });
        if (!isCurrent()) return;
        paths = listing.paths;
        unreadableFolders = listing.partialErrors.length;
      }
      const filtered = filterSearchPaths(paths ?? [], root, state);
      if (filtered !== null) {
        paths = filtered;
        if (paths.length === 0) {
          deps.setProjectSearchResults([]);
          deps.setProjectSearchStatus("No files match the include/exclude patterns.");
          return;
        }
      }
      if (paths && unsaved.keys.size > 0) {
        paths = paths.filter(isOnDiskOnly);
      }
      stream.setTotal(paths ? paths.length : null);
      stream.showStart();
      let scannedCount = 0;
      let outcome: Awaited<ReturnType<typeof searchInProject>>;
      try {
        outcome = await searchInProject(root, query, {
          files: paths,
          isCancelled: () => !isCurrent(),
          onProgress: () => {
            if (!isCurrent()) return false;
            scannedCount += 1;
            stream.progress(scannedCount);
            return isCurrent();
          },
          onFileResult: (result) => stream.add(result),
        });
      } finally {
        stream.dispose();
      }
      if (!isCurrent()) {
        return;
      }
      if (!outcome.ok) {
        deps.setProjectSearchResults([]);
        deps.setProjectSearchStatus(outcome.reason);
        return;
      }
      const results = withUnsaved(outcome.results);
      deps.setProjectSearchResults(results);
      deps.setProjectSearchStatus(finalStatus({
        ...outcome,
        results,
        scannedFiles: outcome.scannedFiles + unsaved.keys.size,
        filtered: filtered !== null,
        unreadableFolders,
      }));
    } catch (error: unknown) {
      if (generation === deps.getProjectSearchGeneration()) {
        deps.setProjectSearchStatus(`Search failed: ${getErrorMessage(error)}`);
      }
    } finally {
      stream.dispose();
      clearTimeout(catalogTimer);
      if (generation === deps.getProjectSearchGeneration()) {
        deps.setProjectSearchRunning(false);
      }
    }
  }

  /**
   * Replace in one listed file: in its editor when it has unsaved edits (the
   * search showed that text; the result stays unsaved and undoable),
   * otherwise on disk, refreshing an open copy. `onlyAt` limits the replace
   * to some matches; if any of them is gone the file is left alone.
   */
  async function replaceInListedFile(
    root: string,
    path: string,
    query: SearchQuery,
    onlyAt?: ReadonlySet<number>,
  ): Promise<FileReplaceOutcome> {
    const scope = onlyAt ? { onlyAt } : undefined;
    const decision = decideReplaceAllForPath(path);
    if (decision.kind === "skip-dirty") {
      if (!deps.replaceInOpenDocument) {
        return { kind: "skipped-dirty" };
      }
      const outcome = deps.replaceInOpenDocument(decision.contextId, decision.documentId, query, scope);
      if (outcome.ok) {
        return { kind: "replaced", count: outcome.count, unsaved: true, content: outcome.content, changes: outcome.changes };
      }
      return outcome.reason === "gone" ? { kind: "skipped-dirty" } : { kind: outcome.reason };
    }
    const outcome = await replaceInProjectFile(root, path, query, scope);
    if (outcome.ok) {
      syncOpenDocumentAfterReplaceService(
        path,
        outcome.content,
        outcome.fingerprint,
        { lineEnding: outcome.lineEnding, hasBom: outcome.hasBom },
      );
      return { kind: "replaced", count: outcome.count, unsaved: false, content: outcome.content, changes: outcome.changes };
    }
    switch (outcome.reason) {
      case REPLACE_SKIPPED_NOT_UTF8:
        return { kind: "not-utf8" };
      case REPLACE_SKIPPED_STALE:
        return { kind: "stale" };
      case REPLACE_SKIPPED_NO_MATCHES:
        return { kind: "no-matches" };
      default:
        return { kind: "failed", reason: outcome.reason };
    }
  }

  /**
   * Replace-all across the project. Takes the *current* search results so the
   * handler can be pure logic — the component owns the live result array.
   * Files whose list was trimmed (dismissed matches) get only their listed
   * matches replaced. `confirm: false` skips the confirmation (the replace
   * preview already showed what changes).
   */
  async function replaceAllInProjectWithResults(
    state: ProjectSearchQueryState,
    results: ProjectSearchResult[],
    rerunSearch: () => Promise<void>,
    options: { confirm?: boolean } = {},
  ): Promise<void> {
    const root = deps.getActiveWorkspaceRoot();
    if (!root || results.length === 0) {
      deps.notify("Nothing to replace.");
      return;
    }
    if (totalMatchCount(results) >= MAX_SEARCH_TOTAL_MATCHES) {
      deps.notify("Refine the search before replacing: the result limit was reached.");
      return;
    }
    const query = buildProjectSearchQuery(state);
    const validation = validateSearchQuery(query);
    if (!validation.ok) {
      deps.notify(validation.reason);
      return;
    }
    const totalFiles = results.length;
    const totalMatches = totalMatchCount(results);
    const unsavedCount = results.filter((result) => result.unsaved).length;
    const confirmationGeneration = deps.getProjectSearchGeneration();
    if (options.confirm !== false) {
      const confirmed = await requestConfirm({
        title: "Replace in Project",
        message: `Replace ${totalMatches} match${totalMatches === 1 ? "" : "es"} in ${totalFiles} file${totalFiles === 1 ? "" : "s"}?${
          unsavedCount > 0 && deps.replaceInOpenDocument
            ? ` ${unsavedCount} file${unsavedCount === 1 ? " has" : "s have"} unsaved changes: ${unsavedCount === 1 ? "it is" : "they are"} changed in the editor and stay unsaved.`
            : ""
        }`,
        confirmLabel: "Replace All",
        danger: true,
        // Beside the panel's Replace All button when it is on screen (the
        // command can also run from the keyboard).
        anchor: anchorFromElement(document.querySelector("[data-project-replace-all]")),
      });
      if (!confirmed || confirmationGeneration !== deps.getProjectSearchGeneration()
        || root !== deps.getActiveWorkspaceRoot()) {
        return;
      }
    }
    deps.setProjectSearchRunning(true);
    deps.setProjectSearchStatus("Replacing…");
    let replaced = 0;
    let files = 0;
    let failures = 0;
    let skippedDirty = 0;
    let replacedUnsaved = 0;
    let skippedNonUtf8 = 0;
    let stale = 0;
    let cancelled = false;
    // P03-08-31: the replace loop is a long mutation; report progress so the
    // status bar reflects how far along it is, and honor the search generation
    // so starting a new search (or closing the panel) cancels an in-flight
    // replace instead of letting it run to completion in the background.
    const replaceGeneration = deps.bumpProjectSearchGeneration();
    const progressInterval = Math.max(1, Math.floor(totalFiles / 20));
    try {
      for (let index = 0; index < results.length; index += 1) {
        if (replaceGeneration !== deps.getProjectSearchGeneration()
          || root !== deps.getActiveWorkspaceRoot()) {
          cancelled = true;
          break;
        }
        if (index % progressInterval === 0 && index > 0) {
          deps.setProjectSearchStatus(
            `Replacing… ${index}/${totalFiles} files`,
          );
        }
        const result = results[index]!;
        const outcome = await replaceInListedFile(root, result.path, query, replaceScopeFor(result));
        switch (outcome.kind) {
          case "replaced":
            replaced += outcome.count;
            files += 1;
            if (outcome.unsaved) replacedUnsaved += 1;
            break;
          case "skipped-dirty":
            skippedDirty += 1;
            break;
          case "stale":
            stale += 1;
            break;
          case "not-utf8":
            // Non-UTF-8 files are skipped rather than corrupted (C5); surface
            // the count so the user knows matches were left untouched.
            skippedNonUtf8 += 1;
            break;
          case "failed":
            failures += 1;
            break;
          case "no-matches":
            break;
        }
      }
      if (cancelled || replaceGeneration !== deps.getProjectSearchGeneration()) {
        deps.notify(`Replace cancelled — ${replaced} occurrence(s) replaced before cancel.`);
        return;
      }
      deps.setProjectSearchStatus(
        `Replaced ${replaced} occurrence(s) in ${files} file(s)${
          replacedUnsaved > 0 ? ` (${replacedUnsaved} in unsaved editors — save to keep)` : ""
        }${
          failures > 0 ? `; ${failures} file(s) failed` : ""
        }${skippedDirty > 0 ? `; skipped ${skippedDirty} file(s) with unsaved changes` : ""}${
          skippedNonUtf8 > 0 ? `; skipped ${skippedNonUtf8} non-UTF-8 file(s)` : ""
        }${stale > 0 ? `; skipped ${stale} file(s) changed since the search` : ""}`,
      );
      deps.notify(
        [
          `Replaced ${replaced} occurrence(s) in ${files} file(s).`,
          replacedUnsaved > 0 ? `${replacedUnsaved} unsaved file(s) changed in the editor; save to keep.` : "",
          skippedDirty > 0 ? `Skipped ${skippedDirty} with unsaved changes.` : "",
          skippedNonUtf8 > 0 ? `Skipped ${skippedNonUtf8} non-UTF-8 file(s).` : "",
          stale > 0 ? `Skipped ${stale} file(s) that changed since the search.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
      await rerunSearch();
    } catch (error: unknown) {
      if (replaceGeneration === deps.getProjectSearchGeneration()) {
        deps.setProjectSearchStatus(`Replace failed: ${getErrorMessage(error)}`);
      }
    } finally {
      if (replaceGeneration === deps.getProjectSearchGeneration()) {
        deps.setProjectSearchRunning(false);
      }
    }
  }

  /** Matches dismissed from the current list (reset by each search). */
  let dismissedMatches = 0;
  /** A single-file replace is in flight; further row actions wait for it. */
  let rowReplaceBusy = false;

  function listStatus(results: readonly ProjectSearchResult[], lead?: string): string {
    const matches = totalMatchCount(results);
    return [
      lead,
      matches === 0 ? "No results left" : `${plural(matches, "result")} in ${plural(results.length, "file")}`,
      dismissedMatches > 0 ? `${dismissedMatches} dismissed` : "",
    ].filter(Boolean).join(" · ");
  }

  /**
   * Remove a file, or one match, from the result list. Replace All and the
   * replace preview then leave it alone.
   */
  function dismissProjectSearchResult(path: string, matchFrom?: number): void {
    const results = deps.getProjectSearchResults();
    const index = results.findIndex((result) => result.path === path);
    if (index < 0) {
      return;
    }
    const result = results[index]!;
    const next = [...results];
    if (matchFrom === undefined) {
      dismissedMatches += result.matches.length;
      next.splice(index, 1);
    } else {
      const matches = result.matches.filter((match) => match.from !== matchFrom);
      if (matches.length === result.matches.length) {
        return;
      }
      dismissedMatches += 1;
      if (matches.length === 0) {
        next.splice(index, 1);
      } else {
        next[index] = { ...result, matches, partial: true };
      }
    }
    deps.setProjectSearchResults(next);
    deps.setProjectSearchStatus(listStatus(next));
  }

  /**
   * Replace in one file of the list, or in one of its matches, and update the
   * list in place (no new search): replaced matches leave it, and the file's
   * other matches move with the edit.
   */
  async function replaceInProjectSearchResult(
    state: ProjectSearchQueryState,
    path: string,
    matchFrom?: number,
  ): Promise<void> {
    const root = deps.getActiveWorkspaceRoot();
    const result = deps.getProjectSearchResults().find((candidate) => candidate.path === path);
    if (!root || !result || rowReplaceBusy) {
      return;
    }
    const query = buildProjectSearchQuery(state);
    const validation = validateSearchQuery(query);
    if (!validation.ok) {
      deps.notify(validation.reason);
      return;
    }
    const onlyAt = matchFrom !== undefined ? new Set([matchFrom]) : replaceScopeFor(result);
    const generation = deps.getProjectSearchGeneration();
    const name = relativePathFromRoot(path, root);
    rowReplaceBusy = true;
    let outcome: FileReplaceOutcome;
    try {
      outcome = await replaceInListedFile(root, path, query, onlyAt);
    } catch (error: unknown) {
      outcome = { kind: "failed", reason: getErrorMessage(error) };
    } finally {
      rowReplaceBusy = false;
    }
    // A new search replaced the list meanwhile: it already shows the result.
    if (generation !== deps.getProjectSearchGeneration() || root !== deps.getActiveWorkspaceRoot()) {
      return;
    }
    if (outcome.kind !== "replaced") {
      const reason = {
        stale: "it changed since the search — search again",
        "no-matches": "no matches are left in it — search again",
        "not-utf8": "it is not valid UTF-8 text",
        "skipped-dirty": "it has unsaved changes",
        failed: outcome.kind === "failed" ? outcome.reason : "",
      }[outcome.kind];
      deps.notify(`Nothing replaced in ${name}: ${reason}.`);
      deps.setProjectSearchStatus(`Nothing replaced in ${name}: ${reason}`);
      return;
    }
    const replacedFroms = onlyAt ?? new Set(result.matches.map((match) => match.from));
    const current = deps.getProjectSearchResults();
    const index = current.findIndex((candidate) => candidate.path === path);
    const next = [...current];
    if (index >= 0) {
      const updated = matchFrom === undefined
        ? null
        : updateResultAfterReplace(current[index]!, replacedFroms, outcome.changes, outcome.content, query);
      if (updated) {
        next[index] = { ...updated, unsaved: updated.unsaved || outcome.unsaved };
      } else {
        next.splice(index, 1);
      }
    }
    deps.setProjectSearchResults(next);
    deps.setProjectSearchStatus(listStatus(
      next,
      `Replaced ${outcome.count} in ${name}${outcome.unsaved ? " (unsaved — save to keep)" : ""}`,
    ));
  }

  /**
   * What replacing in one listed file would change, for the replace preview.
   * Reads the editor text for files with unsaved edits, as the search did.
   */
  async function loadReplacePlan(
    state: ProjectSearchQueryState,
    result: ProjectSearchResult,
  ): Promise<ReplacePlanLoad> {
    const root = deps.getActiveWorkspaceRoot();
    if (!root) {
      return { ok: false, reason: "Open a workspace first." };
    }
    const query = buildProjectSearchQuery(state);
    const validation = validateSearchQuery(query);
    if (!validation.ok) {
      return { ok: false, reason: validation.reason };
    }
    const key = normalizePathSync(result.path);
    const unsaved = deps.getUnsavedDocuments?.(root)
      .find((document) => normalizePathSync(document.path) === key);
    let content: string;
    if (unsaved) {
      content = unsaved.content;
    } else {
      const read = await readProjectTextFile(root, result.path);
      if (!read.ok) {
        return { ok: false, reason: read.reason };
      }
      content = read.content;
    }
    const plan = planFileReplace(content, query, replaceScopeFor(result));
    if (plan.stale) {
      return { ok: false, reason: "The file changed since the search. Search again to preview it." };
    }
    if (plan.changes.length === 0) {
      return { ok: false, reason: "No matches are left in the file. Search again." };
    }
    return { ok: true, plan, unsaved: Boolean(unsaved) };
  }

  /**
   * Open a result and select the matched text (not just the line start), so
   * the hit is visible and ready to edit. Markdown files shown as a rendered
   * preview switch to the editor, as heading jumps do: the match cannot be
   * selected inside rendered HTML.
   */
  async function openProjectSearchResult(
    path: string,
    match: Pick<ProjectSearchMatch, "line" | "column" | "length">,
    options: { focusEditor?: boolean } = {},
  ): Promise<void> {
    await deps.openAndActivatePath(path);
    if (match.line <= 0) {
      return;
    }
    // Wait for Svelte to flush the open-pipeline DOM update so the new
    // editor runner is installed before goToLine runs (pre-L14 behavior).
    await tick();
    if (deps.getActiveDocumentMarkdownViewMode() === "preview") {
      deps.setMarkdownViewMode("edit");
      await tick();
    }
    const workbench = deps.getEditorWorkbench();
    workbench.getActiveRunner()?.goToLine(match.line, match.column, match.length);
    if (options.focusEditor) {
      workbench.getActiveHost()?.focus();
    }
  }

  // -----------------------------------------------------------------------
  // Quick open
  // -----------------------------------------------------------------------

  async function handleQuickOpenSelect(
    path: string,
    location: { line: number | null; column: number | null } = { line: null, column: null },
  ): Promise<void> {
    const targetPaneId = deps.getQuickOpenOpenerPaneId() ?? deps.getEditorLayoutActivePaneId();
    const result = await openActivePathInPane(path, deps.getCurrentWindowId(), targetPaneId);
    deps.notify(describeOpenActivePathResult(result));
    if (result.kind === "failed" || result.kind === "missing") {
      // Keep the picker open so the user sees the failure and can retry.
      return;
    }
    deps.setQuickOpenOpen(false);
    if (location.line !== null) {
      // `file:line[:column]` — wait for the editor runner, then jump.
      await tick();
      if (deps.getActiveDocumentMarkdownViewMode() === "preview") {
        deps.setMarkdownViewMode("edit");
        await tick();
      }
      const workbench = deps.getEditorWorkbench();
      workbench.getActiveRunner()?.goToLine(location.line, location.column ?? undefined);
      workbench.getActiveHost()?.focus();
    }
  }

  // -----------------------------------------------------------------------
  // Heading jump / bookmark list / snippet insert
  // -----------------------------------------------------------------------

  function handleHeadingJumpSelect(headingKey: string): void {
    // Preview-only: switch to edit so the CodeMirror host can reveal the heading.
    if (deps.getActiveDocumentMarkdownViewMode() === "preview") {
      deps.setMarkdownViewMode("edit");
    }
    const workbench = deps.getEditorWorkbench();
    const host = workbench.getActiveHost();
    host?.actions.navigation.jumpToHeading(headingKey);
    host?.focus();
    deps.setHeadingJumpOpen(false);
  }

  function handleBookmarkListSelect(line: number): void {
    const workbench = deps.getEditorWorkbench();
    const host = workbench.getActiveHost();
    if (host) {
      host.actions.navigation.goToLine(line);
      host.focus();
    }
    deps.setBookmarkListOpen(false);
  }

  function handleSnippetInsertSelect(snippetId: string): void {
    const captured = deps.getSnippetInsertHostIdentity();
    const workbench = deps.getEditorWorkbench();
    const host = workbench.getActiveHost();
    // Reject stale pane/document after a context switch while the picker was open.
    if (
      !host ||
      !captured ||
      host.identity.paneId !== captured.paneId ||
      host.identity.documentId !== captured.documentId ||
      host.identity.generation !== captured.generation
    ) {
      deps.notify("Snippet insert cancelled — editor context changed.");
      deps.setSnippetInsertOpen(false);
      deps.setSnippetInsertHostIdentity(null);
      return;
    }
    if (deps.getActiveDocumentMarkdownViewMode() === "preview") {
      deps.setMarkdownViewMode("edit");
    }
    host.actions.snippets.insert(snippetId);
    host.focus();
    deps.setSnippetInsertOpen(false);
    deps.setSnippetInsertHostIdentity(null);
  }

  // -----------------------------------------------------------------------
  // Session list panel
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // Add multiple workspaces
  // -----------------------------------------------------------------------

  /**
   * "Add multiple…" flow (decision 8): folder picker → list immediate
   * subfolders → modal with checkboxes (default unchecked, existing excluded)
   * → batch add. Reuses the same add logic per path as `workspace.add`
   * (duplicates skipped, access errors notified).
   */
  async function openAddMultipleWorkspaces(): Promise<void> {
    const parent = await openFolderDialog();
    if (!parent) {
      return;
    }
    deps.setAddMultipleOpen(true);
    deps.setAddMultipleLoading(true);
    deps.setAddMultipleError(null);
    deps.setAddMultipleParentPath(parent);
    deps.setAddMultipleEntries([]);
    deps.setAddMultipleSelected(new Set());
    try {
      const existing = new Set(
        deps.getWorkspaceRoots().map((root) => normalizePathSync(root)),
      );
      const entries = await collectImmediateSubfolders(parent, existing);
      deps.setAddMultipleEntries(entries);
    } catch (error) {
      deps.setAddMultipleError(error instanceof Error ? error.message : String(error));
    } finally {
      deps.setAddMultipleLoading(false);
    }
  }

  function toggleAddMultipleEntry(path: string, checked: boolean, selected: Set<string>): Set<string> {
    const next = new Set(selected);
    if (checked) {
      next.add(path);
    } else {
      next.delete(path);
    }
    return next;
  }

  async function confirmAddMultiple(selectedPaths: string[]): Promise<void> {
    deps.setAddMultipleOpen(false);
    deps.setAddMultipleEntries([]);
    deps.setAddMultipleSelected(new Set());
    deps.setAddMultipleParentPath(null);
    let added = 0;
    let blocked = 0;
    for (const path of selectedPaths) {
      const created = await addWorkspaceToWindow(path);
      if (created) {
        added += 1;
      } else {
        blocked += 1;
      }
    }
    if (added > 0) {
    }
    const parts: string[] = [];
    if (added > 0) {
      parts.push(`Added ${added} workspace${added === 1 ? "" : "s"}.`);
    }
    if (blocked > 0) {
      parts.push(`${blocked} already open or blocked.`);
    }
    if (parts.length > 0) {
      deps.notify(parts.join(" "));
    }
  }

  function cancelAddMultiple(): void {
    deps.setAddMultipleOpen(false);
    deps.setAddMultipleEntries([]);
    deps.setAddMultipleSelected(new Set());
    deps.setAddMultipleError(null);
    deps.setAddMultipleParentPath(null);
  }

  return {
    buildProjectSearchQuery,
    runProjectSearch,
    replaceAllInProjectWithResults,
    replaceInProjectSearchResult,
    dismissProjectSearchResult,
    loadReplacePlan,
    openProjectSearchResult,
    handleQuickOpenSelect,
    handleHeadingJumpSelect,
    handleBookmarkListSelect,
    handleSnippetInsertSelect,
    openAddMultipleWorkspaces,
    toggleAddMultipleEntry,
    confirmAddMultiple,
    cancelAddMultiple,
  };
}

export type OverlayHostHandlers = ReturnType<typeof createOverlayHostHandlers>;

/**
 * Compute the search-query regex validation error string (empty when valid or
 * when regex mode is off / the query is blank). Lifted verbatim from the
 * inline `$derived.by` so the component's reactive derivation can call into
 * pure logic.
 */
export function computeProjectSearchQueryError(query: string, regex: boolean): string {
  if (!regex || !query.trim()) {
    return "";
  }
  try {
    void new RegExp(query, "mu");
    return "";
  } catch (error: unknown) {
    return error instanceof Error ? error.message : "Invalid regular expression.";
  }
}
