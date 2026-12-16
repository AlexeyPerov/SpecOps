<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import {
    DEFAULT_CONSOLE_HEIGHT_PX,
    MIN_CONSOLE_HEIGHT_PX,
    normalizeConsoleHeightPx,
  } from "../services/consoleTabPrefs";
  import type { ProjectSearchMatch, ProjectSearchResult } from "../services/projectSearch";
  import { startPointerDrag } from "./pointerDrag";
  import { relativePathFromRoot } from "../services/workspaceTraversal";
  import { emptySet } from "../collections/emptyCollections";
  import type { ProjectSearchFilters, ProjectSearchReplaceActions } from "./overlays/overlayHostTypes";
  import { createSearchQuery } from "../editor/searchQuery";
  import { replacementForMatch } from "../services/projectReplacePreview";
  import {
    DEFAULT_PROJECT_SEARCH_WIDTH_PX,
    MIN_PROJECT_SEARCH_WIDTH_PX,
    normalizeProjectSearchWidthPx,
    type ProjectSearchDock,
  } from "../services/projectSearchPrefs";

  interface Props {
    workspaceRoot?: string | null;
    /** Under the editor ("bottom") or in a column beside it ("side"). */
    dock?: ProjectSearchDock;
    onDockChange?: (dock: ProjectSearchDock) => void;
    /** Width when docked at the side. */
    widthPx?: number;
    onWidthChange?: (widthPx: number) => void;
    heightPx?: number;
    onHeightChange?: (heightPx: number) => void;
    onHeightCommit?: () => void;
    onClose?: () => void;
    query?: string;
    replaceValue?: string;
    caseSensitive?: boolean;
    wholeWord?: boolean;
    regex?: boolean;
    /** Inline regex validation error (empty string when the query is valid). */
    queryError?: string;
    results?: ProjectSearchResult[];
    running?: boolean;
    status?: string;
    /** Increments when an external caller wants the Find (or Replace) field focused. */
    focusNonce?: number;
    focusReplace?: boolean;
    onQueryChange?: (value: string) => void;
    onReplaceValueChange?: (value: string) => void;
    onCaseSensitiveChange?: (value: boolean) => void;
    onWholeWordChange?: (value: boolean) => void;
    onRegexChange?: (value: boolean) => void;
    onRunSearch?: () => void;
    onReplaceAll?: () => void;
    /**
     * Open a result at its match. `focusEditor` is set for keyboard Enter so
     * typing can continue in the file; a click keeps focus in the list.
     */
    onOpenResult?: (
      path: string,
      match: { line: number; column: number; length: number },
      options?: { focusEditor?: boolean },
    ) => void;
    /** "Files to include / exclude" and the ignore-files toggle. */
    filters?: ProjectSearchFilters;
    onFiltersChange?: (patch: Partial<ProjectSearchFilters>) => void;
    /** Replace preview and per-row replace / dismiss. */
    replaceActions?: ProjectSearchReplaceActions;
  }

  let {
    workspaceRoot = null,
    dock = "bottom",
    onDockChange,
    widthPx = DEFAULT_PROJECT_SEARCH_WIDTH_PX,
    onWidthChange,
    heightPx = DEFAULT_CONSOLE_HEIGHT_PX,
    onHeightChange,
    onHeightCommit,
    onClose,
    query = "",
    replaceValue = "",
    caseSensitive = false,
    wholeWord = false,
    regex = false,
    queryError = "",
    results = [],
    running = false,
    status = "",
    focusNonce = 0,
    focusReplace = false,
    onQueryChange,
    onReplaceValueChange,
    onCaseSensitiveChange,
    onWholeWordChange,
    onRegexChange,
    onRunSearch,
    onReplaceAll,
    onOpenResult,
    filters = { include: "", exclude: "", useIgnoreFiles: true },
    onFiltersChange,
    replaceActions,
  }: Props = $props();

  let isResizing = $state(false);
  let activeResizeTeardown: (() => void) | null = null;
  let collapsedFiles = $state<Set<string>>(new Set());
  /**
   * P03-08-31: a broad query can mount ~10k unvirtualized match rows, which
   * janks the panel and the whole window on mount/scroll. Instead of full
   * scroll-window virtualization, cap the rendered matches per file and reveal
   * the rest on demand — file headers are bounded by file count, so the only
   * unbounded axis is per-file matches, and this bounds it. Collapsed-by-
   * default for files with many matches keeps the initial paint cheap.
   */
  const MAX_MATCHES_PER_FILE_RENDER = 50;
  let expandedMatchFiles = $state<Set<string>>(new Set());
  let showReplace = $state(false);
  let findInputEl: HTMLInputElement | null = $state(null);
  let replaceInputEl: HTMLInputElement | null = $state(null);
  let resultsEl: HTMLDivElement | null = $state(null);
  /** Include/exclude rows; shown on demand, and whenever a filter is set. */
  let showDetails = $state(false);
  const filtersActive = $derived(
    Boolean(filters.include.trim() || filters.exclude.trim()) || !filters.useIgnoreFiles,
  );

  /** Navigation and replacement are disabled when the query is blank or invalid. */
  const canSearch = $derived(query.length > 0 && !queryError);
  const canReplace = $derived(canSearch && results.length > 0);
  /** Rows show each match as it would read after the replace. */
  const replacing = $derived(showReplace && canSearch);
  const replaceQuery = $derived(createSearchQuery({
    text: query,
    replacement: replaceValue,
    caseSensitive,
    wholeWord,
    regexp: regex,
  }));
  /** Row actions (replace / dismiss) are off while a scan or replace runs. */
  const rowActions = $derived(replaceActions && !running ? replaceActions : null);

  function clampHeight(next: number): number {
    return normalizeConsoleHeightPx(next);
  }

  function handleResizeStart(event: PointerEvent): void {
    event.preventDefault();
    activeResizeTeardown?.();
    isResizing = true;
    const pointerId = event.pointerId;
    const startY = event.clientY;
    const startX = event.clientX;
    const startHeight = heightPx;
    const startWidth = widthPx;
    const side = dock === "side";
    const target = event.currentTarget as HTMLElement | null;
    target?.setPointerCapture(pointerId);

    const teardown = startPointerDrag({
      pointerId,
      target,
      onMove: (moveEvent) => {
        if (side) {
          // The column sits right of the editor: dragging left widens it.
          onWidthChange?.(normalizeProjectSearchWidthPx(startWidth + startX - moveEvent.clientX));
          return;
        }
        const deltaY = startY - moveEvent.clientY;
        onHeightChange?.(clampHeight(startHeight + deltaY));
      },
      onEnd: () => {
        isResizing = false;
        activeResizeTeardown = null;
        onHeightCommit?.();
      },
    });

    activeResizeTeardown = () => {
      isResizing = false;
      teardown();
    };
  }

  onDestroy(() => {
    activeResizeTeardown?.();
    activeResizeTeardown = null;
  });

  function handleResizeDoubleClick(): void {
    if (dock === "side") {
      onWidthChange?.(DEFAULT_PROJECT_SEARCH_WIDTH_PX);
    } else {
      onHeightChange?.(DEFAULT_CONSOLE_HEIGHT_PX);
    }
    onHeightCommit?.();
  }

  function toggleFile(path: string): void {
    const next = new Set(collapsedFiles);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    collapsedFiles = next;
  }

  function isFileCollapsed(path: string): boolean {
    return collapsedFiles.has(path);
  }

  function visibleMatchesFor(result: ProjectSearchResult): ProjectSearchMatch[] {
    if (expandedMatchFiles.has(result.path)) {
      return result.matches;
    }
    return result.matches.slice(0, MAX_MATCHES_PER_FILE_RENDER);
  }

  function hiddenMatchCountFor(result: ProjectSearchResult): number {
    if (expandedMatchFiles.has(result.path)) {
      return 0;
    }
    return Math.max(0, result.matches.length - MAX_MATCHES_PER_FILE_RENDER);
  }

  function showAllMatchesFor(path: string): void {
    const next = new Set(expandedMatchFiles);
    next.add(path);
    expandedMatchFiles = next;
  }

  function preview(match: ProjectSearchMatch) {
    const start = Math.max(0, match.column - 1 - (match.lineTextStart ?? 0));
    const left = Math.max(0, start - 60);
    const end = Math.min(match.lineText.length, start + match.length);
    return {
      before: (left || match.lineTextStart ? "…" : "") + match.lineText.slice(left, start),
      hit: match.lineText.slice(start, Math.min(end, start + 160)) || "▏",
      after: (end > start + 160 ? "…" : "") + match.lineText.slice(end, end + 100)
        + (match.lineText.length > end + 100 ? "…" : ""),
    };
  }

  async function focusField(): Promise<void> {
    await tick();
    if (focusReplace && showReplace) {
      replaceInputEl?.focus();
      replaceInputEl?.select();
    } else {
      findInputEl?.focus();
      findInputEl?.select();
    }
  }

  // Re-focus when an opener asks for it (e.g. Cmd+Shift+R should land in Replace).
  // "Find in Folder" sets an include pattern, so reveal the filter rows then.
  $effect(() => {
    if (focusNonce > 0) {
      if (focusReplace) {
        showReplace = true;
      }
      if (untrack(() => filtersActive)) {
        showDetails = true;
      }
      void focusField();
    }
  });

  // P03-08-31: reset per-file collapse/expansion when a new search starts (the
  // result list is cleared first), so stale expand state from a previous query
  // does not bleed into the new one. Results now stream in while a scan runs;
  // resetting on every update would undo the user's collapses mid-scan.
  $effect(() => {
    if (results.length === 0) {
      collapsedFiles = emptySet<string>();
      expandedMatchFiles = emptySet<string>();
    }
  });

  function splitPath(path: string): { name: string; dir: string } {
    const relative = workspaceRoot ? relativePathFromRoot(path, workspaceRoot) : path;
    const slash = relative.lastIndexOf("/");
    return slash >= 0
      ? { name: relative.slice(slash + 1), dir: relative.slice(0, slash) }
      : { name: relative, dir: "" };
  }

  /** Focusable rows of the result tree, in visual order. */
  function resultRows(): HTMLElement[] {
    return resultsEl
      ? [...resultsEl.querySelectorAll<HTMLElement>("[data-ps-row]")]
      : [];
  }

  function focusRow(index: number): void {
    const rows = resultRows();
    if (rows.length === 0) return;
    const clamped = Math.max(0, Math.min(rows.length - 1, index));
    rows[clamped]!.focus();
    rows[clamped]!.scrollIntoView?.({ block: "nearest" });
  }

  /**
   * Arrow-key navigation through files and matches (roving focus), like a
   * tree: Up/Down move, Home/End jump, Left collapses a file or moves from a
   * match to its file, Right expands. Enter on a match opens it in the editor.
   */
  function handleResultsKeydown(event: KeyboardEvent): void {
    const rows = resultRows();
    const current = rows.indexOf(document.activeElement as HTMLElement);
    if (current < 0) return;
    const row = rows[current]!;
    const filePath = row.dataset.psFile ?? "";
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusRow(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (current === 0) {
          findInputEl?.focus();
        } else {
          focusRow(current - 1);
        }
        break;
      case "Home":
        event.preventDefault();
        focusRow(0);
        break;
      case "End":
        event.preventDefault();
        focusRow(rows.length - 1);
        break;
      case "ArrowLeft":
        event.preventDefault();
        if (row.dataset.psRow === "match") {
          focusRow(rows.findIndex((candidate) =>
            candidate.dataset.psRow === "file" && candidate.dataset.psFile === filePath));
        } else if (!isFileCollapsed(filePath)) {
          toggleFile(filePath);
        }
        break;
      case "ArrowRight":
        event.preventDefault();
        if (row.dataset.psRow === "file") {
          if (isFileCollapsed(filePath)) {
            toggleFile(filePath);
          } else {
            focusRow(current + 1);
          }
        }
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
        break;
      case "Delete":
      case "Backspace":
        if (rowActions && (row.dataset.psRow === "file" || row.dataset.psRow === "match")) {
          event.preventDefault();
          rowActions.dismiss(filePath, rowMatchFrom(row));
          void tick().then(() => focusRow(current));
        }
        break;
      case "Enter":
        // Mod+Enter replaces the focused file or match (replace mode only).
        if ((event.metaKey || event.ctrlKey) && rowActions && replacing
          && (row.dataset.psRow === "file" || row.dataset.psRow === "match")) {
          event.preventDefault();
          event.stopPropagation();
          rowActions.replace(filePath, rowMatchFrom(row));
        }
        break;
    }
  }

  function rowMatchFrom(row: HTMLElement): number | undefined {
    const value = row.dataset.psFrom;
    return value === undefined ? undefined : Number(value);
  }

  function openMatch(path: string, match: ProjectSearchMatch, focusEditor: boolean): void {
    onOpenResult?.(path, { line: match.line, column: match.column, length: match.length }, { focusEditor });
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose?.();
      return;
    }
    if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      focusRow(0);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (canSearch && !running && !event.isComposing) {
        onRunSearch?.();
      }
    }
  }
</script>

{#snippet replaceIcon()}
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.5 5.5h9l-2.5-2.5M13.5 10.5h-9l2.5 2.5" />
  </svg>
{/snippet}

{#snippet dismissIcon()}
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="1.4" stroke-linecap="round">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
{/snippet}

{#snippet previewIcon()}
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="1.4" stroke-linecap="round">
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M8 2.5v11M4.5 6h2M9.5 6h2M10.5 5v2M4.5 10h2M9.5 10h2M10.5 9v2" />
  </svg>
{/snippet}

<section
  class="project-search-panel"
  class:project-search-panel-side={dock === "side"}
  class:project-search-panel-resizing={isResizing}
  aria-label="Find in Workspace"
  style={`--panel-height: ${heightPx}px; --panel-width: ${widthPx}px;`}
>
  <div
    class="panel-resize-handle"
    role="separator"
    aria-orientation={dock === "side" ? "vertical" : "horizontal"}
    aria-label="Resize find-in-project panel"
    aria-valuemin={dock === "side" ? MIN_PROJECT_SEARCH_WIDTH_PX : MIN_CONSOLE_HEIGHT_PX}
    aria-valuenow={dock === "side" ? widthPx : heightPx}
    onpointerdown={handleResizeStart}
    ondblclick={handleResizeDoubleClick}
  ></div>

  <div class="ps-body">
    <div class="ps-form" role="group" aria-label="Search">
      <div class="ps-row">
        <button
          type="button"
          class="ps-chevron"
          title={showReplace ? "Hide replace" : "Show replace"}
          onclick={() => (showReplace = !showReplace)}
        >
          {showReplace ? "▾" : "▸"}
        </button>
        <input
          bind:this={findInputEl}
          type="text"
          class="ps-input"
          class:ps-input-error={Boolean(queryError)}
          placeholder="Search in workspace files"
          value={query}
          oninput={(e) => onQueryChange?.((e.currentTarget as HTMLInputElement).value)}
          onkeydown={handleKeydown}
          aria-invalid={Boolean(queryError)}
          aria-label="Search workspace files"
        />
        <button
          type="button"
          class="search-control-btn"
          class:search-control-btn-active={caseSensitive}
          title="Match case (Alt+C)"
          aria-pressed={caseSensitive}
          onclick={() => onCaseSensitiveChange?.(!caseSensitive)}
        >
          Aa
        </button>
        <button
          type="button"
          class="search-control-btn"
          class:search-control-btn-active={wholeWord}
          title="Whole word (Alt+W)"
          aria-pressed={wholeWord}
          onclick={() => onWholeWordChange?.(!wholeWord)}
        >
          W
        </button>
        <button
          type="button"
          class="search-control-btn"
          class:search-control-btn-active={regex}
          title="Regular expression (Alt+R)"
          aria-pressed={regex}
          onclick={() => onRegexChange?.(!regex)}
        >
          .*
        </button>
        <button
          type="button"
          class="search-control-btn search-control-btn-primary"
          disabled={!running && !canSearch}
          title={running ? "Stop the current operation" : "Search (Enter)"}
          onclick={() => onRunSearch?.()}
        >
          {running ? "Stop" : "Search"}
        </button>
        <button
          type="button"
          class="search-control-btn"
          class:search-control-btn-active={filtersActive}
          title={showDetails ? "Hide file filters" : "Files to include / exclude"}
          aria-expanded={showDetails}
          data-ps-details-toggle
          onclick={() => (showDetails = !showDetails)}
        >
          &hellip;
        </button>
        {#if onDockChange}
          <button
            type="button"
            class="search-control-btn"
            title={dock === "side" ? "Move the panel under the editor" : "Move the panel beside the editor"}
            aria-label={dock === "side" ? "Dock at the bottom" : "Dock at the side"}
            data-ps-dock-toggle
            onclick={() => onDockChange?.(dock === "side" ? "bottom" : "side")}
          >
            {dock === "side" ? "⬓" : "◨"}
          </button>
        {/if}
        <button
          type="button"
          class="search-control-btn"
          title="Close (Escape)"
          onclick={() => onClose?.()}
        >
          &times;
        </button>
      </div>
      {#if showReplace}
        <div class="ps-row">
          <div class="ps-chevron-spacer"></div>
          <input
            bind:this={replaceInputEl}
            type="text"
            class="ps-input"
            placeholder="Replace…"
            value={replaceValue}
            oninput={(e) =>
              onReplaceValueChange?.((e.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="search-control-btn search-control-btn-wide"
            disabled={running || !canReplace}
            title="Replace all matches across the workspace"
            data-project-replace-all
            onclick={() => onReplaceAll?.()}
          >
            Replace All
          </button>
          {#if replaceActions}
            <button
              type="button"
              class="search-control-btn search-control-btn-wide"
              disabled={running || !canReplace}
              title="Review every change as a diff, choose the files, then replace"
              data-project-replace-preview
              onclick={() => replaceActions?.preview()}
            >
              Preview…
            </button>
          {/if}
        </div>
      {/if}
    </div>

    {#if showDetails}
      <div class="ps-form" role="group" aria-label="File filters">
        <div class="ps-row">
          <div class="ps-chevron-spacer"></div>
          <input
            type="text"
            class="ps-input"
            placeholder="Files to include (e.g. *.ts, ./src, docs)"
            aria-label="Files to include"
            value={filters.include}
            oninput={(e) => onFiltersChange?.({ include: (e.currentTarget as HTMLInputElement).value })}
            onkeydown={handleKeydown}
          />
        </div>
        <div class="ps-row">
          <div class="ps-chevron-spacer"></div>
          <input
            type="text"
            class="ps-input"
            placeholder="Files to exclude (e.g. *.test.ts, vendor)"
            aria-label="Files to exclude"
            value={filters.exclude}
            oninput={(e) => onFiltersChange?.({ exclude: (e.currentTarget as HTMLInputElement).value })}
            onkeydown={handleKeydown}
          />
          <button
            type="button"
            class="search-control-btn search-control-btn-wide"
            class:search-control-btn-active={filters.useIgnoreFiles}
            aria-pressed={filters.useIgnoreFiles}
            title={filters.useIgnoreFiles
              ? "Skipping files matched by .gitignore / .ignore — click to search them too"
              : "Searching files matched by .gitignore / .ignore — click to skip them"}
            onclick={() => onFiltersChange?.({ useIgnoreFiles: !filters.useIgnoreFiles })}
          >
            .gitignore
          </button>
        </div>
      </div>
    {/if}

    {#if queryError}
      <div class="ps-query-error" role="alert">{queryError}</div>
    {/if}

    <div class="ps-status" role="status" aria-live="polite">{status || (query ? "" : "Type to search saved files in the workspace.")}</div>
    <div class="ps-scope" title={workspaceRoot ?? undefined}>
      {filters.useIgnoreFiles ? "Skips files in .gitignore, " : "Includes files in .gitignore; skips "}binary files, VCS and dependency/build folders (node_modules, dist, build, target…)
    </div>

    <div
      class="ps-results"
      role="tree"
      tabindex="-1"
      aria-label="Search results"
      aria-busy={running}
      bind:this={resultsEl}
      onkeydown={handleResultsKeydown}
    >
      {#each results as result (result.path)}
        {@const collapsed = isFileCollapsed(result.path)}
        {@const parts = splitPath(result.path)}
        <div class="ps-row-wrap" role="none">
        <button
          type="button"
          class="ps-file"
          role="treeitem"
          aria-expanded={!collapsed}
          aria-selected="false"
          title={result.path}
          data-ps-row="file"
          data-ps-file={result.path}
          onclick={() => toggleFile(result.path)}
        >
          <span class="ps-file-toggle" aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
          <span class="ps-file-path"><span class="ps-file-name">{parts.name}</span>{#if result.unsaved}<span
                class="ps-file-unsaved"
                title="Unsaved changes: matches come from the open editor"
                aria-label="unsaved"
              >●</span>{/if}{#if parts.dir}<span class="ps-file-dir">{parts.dir}</span>{/if}</span>
          <span class="ps-file-count">{result.matches.length}</span>
        </button>
        {#if rowActions}
          {@const actions = rowActions}
          <span class="ps-row-actions">
            {#if replacing}
              <button
                type="button"
                class="ps-row-action"
                title="Preview the changes in this file"
                aria-label={`Preview replace in ${parts.name}`}
                data-ps-action="preview"
                onclick={() => actions.preview(result.path)}
              >{@render previewIcon()}</button>
              <button
                type="button"
                class="ps-row-action"
                title="Replace in this file (Cmd/Ctrl+Enter)"
                aria-label={`Replace in ${parts.name}`}
                data-ps-action="replace"
                onclick={() => actions.replace(result.path)}
              >{@render replaceIcon()}</button>
            {/if}
            <button
              type="button"
              class="ps-row-action"
              title="Dismiss this file (Delete)"
              aria-label={`Dismiss ${parts.name}`}
              data-ps-action="dismiss"
              onclick={() => actions.dismiss(result.path)}
            >{@render dismissIcon()}</button>
          </span>
        {/if}
        </div>
        {#if !collapsed}
          <ul class="ps-matches" role="group">
            {#each visibleMatchesFor(result) as match (match.from)}
              {@const snippet = preview(match)}
              {@const replacementText = replacing ? replacementForMatch(replaceQuery, match) : null}
              <li role="none" class="ps-row-wrap">
                <button
                  type="button"
                  class="ps-match"
                  role="treeitem"
                  aria-selected="false"
                  title={`Line ${match.line}, column ${match.column}`}
                  data-ps-row="match"
                  data-ps-file={result.path}
                  data-ps-from={match.from}
                  onclick={() => openMatch(result.path, match, false)}
                  onkeydown={(event) => {
                    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
                      event.preventDefault();
                      openMatch(result.path, match, true);
                    }
                  }}
                >
                  <span class="ps-match-line">{match.line}</span>
                  <span class="ps-match-text">{snippet.before}{#if replacementText !== null}<del
                        class="ps-hit-old">{snippet.hit}</del><ins class="ps-hit-new">{replacementText}</ins>{:else}<mark
                        >{snippet.hit}</mark>{/if}{snippet.after}</span>
                </button>
                {#if rowActions}
                  {@const actions = rowActions}
                  <span class="ps-row-actions">
                    {#if replacing}
                      <button
                        type="button"
                        class="ps-row-action"
                        title="Replace this match (Cmd/Ctrl+Enter)"
                        aria-label={`Replace match on line ${match.line}`}
                        data-ps-action="replace"
                        onclick={() => actions.replace(result.path, match.from)}
                      >{@render replaceIcon()}</button>
                    {/if}
                    <button
                      type="button"
                      class="ps-row-action"
                      title="Dismiss this match (Delete)"
                      aria-label={`Dismiss match on line ${match.line}`}
                      data-ps-action="dismiss"
                      onclick={() => actions.dismiss(result.path, match.from)}
                    >{@render dismissIcon()}</button>
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
          {@const hidden = hiddenMatchCountFor(result)}
          {#if hidden > 0}
            <div class="ps-show-more">
              <button
                type="button"
                class="ps-show-more-btn"
                data-ps-row="more"
                data-ps-file={result.path}
                onclick={() => showAllMatchesFor(result.path)}
              >
                Show {hidden} more match{hidden === 1 ? "" : "es"} in this file
              </button>
            </div>
          {/if}
        {/if}

      {/each}
    </div>
  </div>
</section>

<style>
  .project-search-panel {
    position: relative;
    min-height: 0;
    height: var(--panel-height);
    overflow: hidden;
    border-top: 1px solid var(--color-border-subtle);
    background: var(--color-surface-1);
    color: var(--color-text-primary);
    display: flex;
    flex-direction: column;
  }

  .project-search-panel-resizing {
    user-select: none;
  }

  /* Docked beside the editor: full height, own width, wrapped controls. */
  .project-search-panel-side {
    height: 100%;
    width: min(var(--panel-width), 50vw);
    border-top: none;
    border-left: 1px solid var(--color-border-subtle);
  }

  .project-search-panel-side .panel-resize-handle {
    top: 0;
    bottom: 0;
    left: -3px;
    right: auto;
    width: 6px;
    height: auto;
    cursor: col-resize;
  }

  .project-search-panel-side .ps-row {
    flex-wrap: wrap;
  }

  .project-search-panel-side .ps-input {
    flex: 1 1 100%;
    order: -1;
  }

  .project-search-panel-side .ps-chevron-spacer {
    display: none;
  }

  .panel-resize-handle {
    position: absolute;
    top: -3px;
    left: 0;
    right: 0;
    height: 6px;
    cursor: row-resize;
    touch-action: none;
    z-index: 2;
  }

  .ps-body {
    min-height: 0;
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    padding: var(--space-4) var(--space-8);
    gap: var(--space-4);
  }

  .ps-form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    flex-shrink: 0;
  }

  .ps-row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .ps-chevron,
  .ps-chevron-spacer {
    width: 20px;
    flex-shrink: 0;
  }

  .ps-chevron {
    height: var(--space-12);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--color-text-secondary);
    cursor: pointer;
    font-size: var(--font-size-md);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }

  .ps-chevron:hover {
    background: var(--color-hover);
    color: var(--color-text-primary);
  }

  .ps-input {
    flex: 1 1 240px;
    min-width: 0;
    height: var(--space-12);
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-sm);
    background: var(--color-bg-root);
    color: var(--color-text-primary);
    padding: 0 var(--space-6);
    font-size: var(--font-size-body);
    font-family: var(--font-family-ui);
    outline: none;
  }

  .ps-input:focus {
    border-color: var(--color-accent);
  }

  .ps-input-error {
    border-color: var(--color-danger);
  }

  .ps-query-error {
    flex-shrink: 0;
    font-size: var(--font-size-status);
    color: var(--color-danger);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Search controls use the shared .search-control-btn vocabulary (U3.1). */

  .ps-status {
    flex-shrink: 0;
    font-size: var(--font-size-status);
    color: var(--color-text-secondary);
  }

  .ps-results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .ps-scope {
    padding: var(--space-4) 0;
    font-size: var(--font-size-status);
    color: var(--color-text-secondary);
  }

  .ps-file {
    width: 100%;
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-2) var(--space-2) 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--color-text-primary);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .ps-file:hover,
  .ps-file:focus-visible,
  .ps-match:focus-visible {
    background: var(--color-hover);
    outline: none;
  }

  .ps-file:focus-visible,
  .ps-match:focus-visible {
    box-shadow: inset 0 0 0 1px var(--color-accent);
  }

  .ps-file-toggle {
    width: 16px;
    flex-shrink: 0;
    color: var(--color-text-secondary);
    font-size: var(--font-size-xs);
    text-align: center;
  }

  .ps-file-path {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-status);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ps-file-name {
    color: var(--color-text-primary);
    font-weight: 600;
  }

  .ps-file-unsaved {
    margin-left: var(--space-3);
    color: var(--color-accent);
    font-size: var(--font-size-xs);
  }

  .ps-file-dir {
    margin-left: var(--space-4);
    color: var(--color-text-secondary);
  }

  .ps-file-count {
    flex-shrink: 0;
    min-width: 18px;
    padding: 0 var(--space-3);
    border-radius: 999px;
    background: var(--color-surface-2);
    font-size: var(--font-size-status);
    color: var(--color-text-secondary);
    text-align: center;
  }

  .ps-matches {
    list-style: none;
    margin: 0 0 var(--space-2) calc(16px + var(--space-3));
    padding: 0;
  }

  .ps-match {
    width: 100%;
    display: flex;
    align-items: baseline;
    gap: var(--space-6);
    border: none;
    background: transparent;
    color: var(--color-text-secondary);
    text-align: left;
    font: inherit;
    font-size: var(--font-size-status);
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .ps-match:hover {
    background: var(--color-hover);
    color: var(--color-text-primary);
  }

  .ps-match-line {
    flex-shrink: 0;
    min-width: 3ch;
    text-align: right;
    color: var(--color-text-secondary);
    font-family: var(--font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }

  .ps-match-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }

  /* Row actions float over the right end of a file or match row. */
  .ps-row-wrap {
    position: relative;
  }

  .ps-row-actions {
    position: absolute;
    top: 50%;
    right: var(--space-2);
    transform: translateY(-50%);
    display: none;
    gap: var(--space-1);
    padding-left: var(--space-4);
    background: var(--color-hover);
    border-radius: var(--radius-sm);
  }

  .ps-row-wrap:hover > .ps-row-actions,
  .ps-row-wrap:focus-within > .ps-row-actions {
    display: flex;
  }

  .ps-row-action {
    display: grid;
    place-items: center;
    width: 20px;
    height: 18px;
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .ps-row-action:hover,
  .ps-row-action:focus-visible {
    background: var(--color-surface-2);
    color: var(--color-text-primary);
    outline: none;
  }

  .ps-hit-old {
    background: color-mix(in srgb, var(--color-diff-removed) 22%, transparent);
    color: var(--color-diff-removed);
    text-decoration: line-through;
    border-radius: 2px;
  }

  .ps-hit-new {
    background: color-mix(in srgb, var(--color-diff-added) 22%, transparent);
    color: var(--color-diff-added);
    text-decoration: none;
    border-radius: 2px;
  }

  .ps-match-text mark {
    background: var(--color-accent);
    color: var(--color-bg-root);
    border-radius: 2px;
  }

  .ps-show-more {
    padding-left: calc(16px + var(--space-3) + var(--space-3));
  }

  .ps-show-more-btn {
    border: none;
    background: transparent;
    color: var(--color-accent);
    cursor: pointer;
    font-size: var(--font-size-status);
    padding: var(--space-1) 0;
    text-align: left;
  }

  .ps-show-more-btn:hover {
    text-decoration: underline;
  }
</style>
