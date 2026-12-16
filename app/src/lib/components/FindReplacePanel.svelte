<script lang="ts">
  import { onMount, onDestroy, untrack } from "svelte";
  import type { FindTarget } from "../editor/previewSearch";
  import type { EditorFindRequest } from "../editor/editorToolController";
  import {
    createSearchQuery,
    escapeRegexForSearch,
    validateSearchQuery,
  } from "../editor/searchQuery";

  let {
    findQuery = $bindable(""),
    replaceValue = $bindable(""),
    findCaseSensitive = $bindable(false),
    findWholeWord = $bindable(false),
    findRegexp = $bindable(false),
    /**
     * Returns single-line selected text to seed the query with (empty when
     * there is nothing useful). Read on open and on every re-focus request.
     */
    getSelectionSeed = () => "",
    /** Focus / next / previous requests from commands while the panel is open. */
    findRequest = { kind: "focus", nonce: 0 } as EditorFindRequest,
    /** The active editor, or a rendered preview's search when one is shown. */
    getEditorRunner = (() => null) as () => FindTarget | null,
    notify = (_message: string) => {},
    /**
     * Identifies what is being searched (document + editor/preview); the
     * query is re-applied when it changes.
     */
    targetKey = null as string | null,
    /** Searching a read-only view (rendered preview): no replace. */
    readOnly = false,
    /**
     * Notifies when the searched text may have changed (edits, re-render) or
     * the selection moved, so the "N of M" counter stays current.
     */
    subscribeTargetChanges = null as ((listener: () => void) => () => void) | null,
    onClose = () => {},
  }: {
    findQuery?: string;
    replaceValue?: string;
    findCaseSensitive?: boolean;
    findWholeWord?: boolean;
    findRegexp?: boolean;
    getSelectionSeed?: () => string;
    findRequest?: EditorFindRequest;
    getEditorRunner?: () => FindTarget | null;
    notify?: (message: string) => void;
    targetKey?: string | null;
    readOnly?: boolean;
    subscribeTargetChanges?: ((listener: () => void) => () => void) | null;
    onClose?: () => void;
  } = $props();

  let findInputEl = $state<HTMLInputElement | undefined>(undefined);
  let replaceInputEl = $state<HTMLInputElement | undefined>(undefined);
  let panelEl = $state<HTMLElement | undefined>(undefined);
  let matchCount = $state(0);
  let currentMatch = $state(0);
  // Imperative timer — not reactive state.
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let countTimer: ReturnType<typeof setTimeout> | null = null;
  let showReplace = $state(true);
  let mounted = false;
  /** Last request nonce handled, so a re-render does not replay a request. */
  let handledRequestNonce = untrack(() => findRequest.nonce);

  /** The unified query assembled from the panel's toggle state. */
  const query = $derived(
    createSearchQuery({
      text: findQuery,
      replacement: replaceValue,
      caseSensitive: findCaseSensitive,
      wholeWord: findWholeWord,
      regexp: findRegexp,
    }),
  );

  /** Inline validation: invalid regex disables navigation and replacement. */
  const validation = $derived(validateSearchQuery(query));
  const queryError = $derived(
    findQuery && !validation.ok ? validation.reason : "",
  );
  // Whitespace is a legitimate query (double spaces, trailing tabs…).
  const canSearch = $derived(findQuery.length > 0 && validation.ok);
  const noMatches = $derived(canSearch && matchCount === 0);

  const matchCountText = $derived(
    findQuery
      ? matchCount === 0
        ? "No results"
        : currentMatch === 0
          ? `${matchCount} found`
          : `${currentMatch} of ${matchCount}`
      : "",
  );

  function close(): void {
    getEditorRunner()?.setSearchQuery(
      createSearchQuery({ text: "", regexp: false }),
    );
    onClose();
  }

  /**
   * Type-ahead search: highlight every match and select the nearest one at or
   * after the selection start, so extending the query keeps the current match.
   */
  function runIncrementalSearch(): void {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    const runner = getEditorRunner();
    if (!findQuery || !validation.ok) {
      matchCount = 0;
      currentMatch = 0;
      runner?.setSearchQuery(createSearchQuery({ text: "", regexp: false }));
      return;
    }
    runner?.setSearchQuery(query);
    runner?.findNext(query, { includeCurrent: true });
    updateMatchInfo();
  }

  function scheduleSearch(): void {
    if (!mounted) return;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(runIncrementalSearch, 120);
  }

  function updateMatchInfo(): void {
    const runner = getEditorRunner();
    if (!findQuery || !runner || !validation.ok) {
      matchCount = 0;
      currentMatch = 0;
      return;
    }
    const info = runner.getMatchInfo(query);
    matchCount = info.total;
    currentMatch = info.current;
  }

  function findNext(): void {
    if (!canSearch) return;
    getEditorRunner()?.findNext(query);
    updateMatchInfo();
  }

  function findPrev(): void {
    if (!canSearch) return;
    getEditorRunner()?.findPrevious(query);
    updateMatchInfo();
  }

  function replaceCurrent(): void {
    if (!canSearch || readOnly) return;
    const replaced = getEditorRunner()?.replaceAndFindNext(query) ?? false;
    if (replaced) {
      updateMatchInfo();
    } else {
      notify("No match to replace.");
    }
  }

  function replaceAll(): void {
    if (!canSearch || readOnly) return;
    const runner = getEditorRunner();
    const count = runner?.replaceAll(query) ?? 0;
    notify(`Replaced ${count} occurrence(s).`);
    runner?.setSearchQuery(query);
    updateMatchInfo();
  }

  /**
   * Seed from the editor selection (escaped in regex mode so the selected text
   * is still matched literally), then focus and select the query field.
   */
  function seedAndFocus(): void {
    const seed = getSelectionSeed();
    if (seed) {
      findQuery = findRegexp ? escapeRegexForSearch(seed) : seed;
    }
    findInputEl?.focus();
    findInputEl?.select();
  }

  function toggleCaseSensitive(): void {
    findCaseSensitive = !findCaseSensitive;
    scheduleSearch();
  }

  function toggleWholeWord(): void {
    findWholeWord = !findWholeWord;
    scheduleSearch();
  }

  function toggleRegexp(): void {
    findRegexp = !findRegexp;
    scheduleSearch();
  }

  function handleKeydown(event: KeyboardEvent): void {
    const isMod = event.metaKey || event.ctrlKey;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }

    if (event.key === "F3") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        findPrev();
      } else {
        findNext();
      }
      return;
    }

    // Cmd/Ctrl+F inside the panel re-selects the query (it used to close the
    // panel, unlike every other editor); Escape is the way out.
    if (isMod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      findInputEl?.focus();
      findInputEl?.select();
      return;
    }

    // Cmd/Ctrl+G (Shift for previous) also steps while the panel has focus.
    if (isMod && !event.altKey && event.key.toLowerCase() === "g") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        findPrev();
      } else {
        findNext();
      }
      return;
    }

    // Option toggles: Alt+C / Alt+W / Alt+R (with Cmd on macOS as well).
    // `event.code` because Option+C types "ç" on macOS.
    if (event.altKey && !event.shiftKey && !event.ctrlKey) {
      const toggle =
        event.code === "KeyC" ? toggleCaseSensitive
        : event.code === "KeyW" ? toggleWholeWord
        : event.code === "KeyR" ? toggleRegexp
        : null;
      if (toggle) {
        event.preventDefault();
        event.stopPropagation();
        toggle();
        return;
      }
    }

    if (event.key === "Enter") {
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      // Cmd/Ctrl+Enter in the replace field replaces every match.
      if (isMod && document.activeElement === replaceInputEl) {
        replaceAll();
        return;
      }
      if (document.activeElement === replaceInputEl && !event.shiftKey) {
        replaceCurrent();
        return;
      }
      if (event.shiftKey) {
        findPrev();
      } else {
        findNext();
      }
      return;
    }

    if (event.key === "Tab" && !isMod) {
      const focused = document.activeElement;
      if (focused === findInputEl && showReplace && replaceInputEl) {
        event.preventDefault();
        replaceInputEl.focus();
        return;
      }
      if (focused === replaceInputEl && findInputEl) {
        event.preventDefault();
        findInputEl.focus();
        return;
      }
    }
  }

  onMount(() => {
    mounted = true;
    panelEl?.addEventListener("keydown", handleKeydown);
    seedAndFocus();
    if (findQuery) {
      runIncrementalSearch();
    }

    return () => {
      panelEl?.removeEventListener("keydown", handleKeydown);
    };
  });

  onDestroy(() => {
    mounted = false;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (countTimer) {
      clearTimeout(countTimer);
      countTimer = null;
    }
    getEditorRunner()?.setSearchQuery(createSearchQuery({ text: "", regexp: false }));
  });

  // Commands routed while the panel is open: Cmd/Ctrl+F re-focuses and
  // re-seeds from the current selection; Find Next/Previous step through
  // matches here so the counter stays in sync.
  $effect(() => {
    const request = findRequest;
    if (!mounted || request.nonce === handledRequestNonce) {
      return;
    }
    handledRequestNonce = request.nonce;
    untrack(() => {
      if (request.kind === "focus") {
        const before = findQuery;
        seedAndFocus();
        if (findQuery !== before || matchCount === 0) {
          runIncrementalSearch();
        }
      } else if (request.kind === "next") {
        findNext();
      } else {
        findPrev();
      }
    });
  });

  // Re-apply the current query when the search target changes: another document
  // in this pane, or the same Markdown file switching between editor and preview.
  //
  // Deliberately depends on `targetKey` alone. `query` is a `$derived` that builds a
  // fresh object on every keystroke, so tracking it made this effect run the whole
  // search synchronously on each input — a compartment reconfigure (which rebuilds the
  // highlight decorations) plus a full-document match count — and then
  // `scheduleSearch`'s 120 ms timer did the same work again a moment later. The
  // debounce was doing nothing. Typing, and the three option toggles, all go through
  // `scheduleSearch`; this effect only covers the target switch.
  $effect(() => {
    if (!mounted || !targetKey) {
      return;
    }
    untrack(() => {
      const runner = getEditorRunner();
      if (findQuery && runner && validation.ok) {
        runner.setSearchQuery(query);
        updateMatchInfo();
      }
    });
  });

  // Keep "N of M" current while the text is edited or the caret moves: the count
  // used to stay frozen until the next Find action.
  $effect(() => {
    const subscribe = subscribeTargetChanges;
    if (!subscribe) {
      return;
    }
    const unsubscribe = subscribe(() => {
      if (!mounted) return;
      if (countTimer) clearTimeout(countTimer);
      countTimer = setTimeout(() => {
        countTimer = null;
        if (mounted && findQuery) updateMatchInfo();
      }, 200);
    });
    return () => {
      unsubscribe();
      if (countTimer) {
        clearTimeout(countTimer);
        countTimer = null;
      }
    };
  });
</script>

<search bind:this={panelEl} class="find-replace-panel" aria-label="Find and Replace">
  <div class="fr-row">
    {#if readOnly}
      <div class="fr-chevron-spacer"></div>
    {:else}
      <button
        type="button"
        class="fr-chevron"
        title={showReplace ? "Hide replace" : "Show replace"}
        onclick={() => (showReplace = !showReplace)}
      >
        {showReplace ? "▾" : "▸"}
      </button>
    {/if}
    <div class="fr-field-group">
      <input
        type="text"
        class="fr-input"
        class:fr-input-error={Boolean(queryError) || noMatches}
        placeholder={readOnly ? "Find in preview" : "Find"}
        bind:value={findQuery}
        bind:this={findInputEl}
        oninput={scheduleSearch}
        aria-invalid={Boolean(queryError)}
        aria-label="Find"
      />
      <span class="fr-counter" class:fr-counter-empty={noMatches} aria-live="polite">{matchCountText}</span>
      <button
        type="button"
        class="search-control-btn"
        class:search-control-btn-active={findCaseSensitive}
        title="Match case (Alt+C)"
        aria-pressed={findCaseSensitive}
        onclick={toggleCaseSensitive}
      >
        Aa
      </button>
      <button
        type="button"
        class="search-control-btn"
        class:search-control-btn-active={findWholeWord}
        title="Whole word (Alt+W)"
        aria-pressed={findWholeWord}
        onclick={toggleWholeWord}
      >
        W
      </button>
      <button
        type="button"
        class="search-control-btn"
        class:search-control-btn-active={findRegexp}
        title="Regular expression (Alt+R)"
        aria-pressed={findRegexp}
        onclick={toggleRegexp}
      >
        .*
      </button>
      <button type="button" class="search-control-btn" title="Previous match (Shift+Enter)" disabled={!canSearch} onclick={findPrev}>
        &#x25B2;
      </button>
      <button type="button" class="search-control-btn" title="Next match (Enter)" disabled={!canSearch} onclick={findNext}>
        &#x25BC;
      </button>
      <button type="button" class="search-control-btn search-control-btn-close" title="Close (Escape)" onclick={close}>
        &times;
      </button>
    </div>
  </div>
  {#if queryError}
    <div class="fr-error" role="alert">{queryError}</div>
  {/if}
  {#if showReplace && !readOnly}
    <div class="fr-row">
      <div class="fr-chevron-spacer"></div>
      <div class="fr-field-group">
        <input
          type="text"
          class="fr-input"
          placeholder="Replace"
          bind:value={replaceValue}
          bind:this={replaceInputEl}
          aria-label="Replace"
        />
        <button type="button" class="search-control-btn search-control-btn-wide" title="Replace current match (Enter)" disabled={!canSearch} onclick={replaceCurrent}>
          Replace
        </button>
        <button type="button" class="search-control-btn search-control-btn-wide" title="Replace all matches (Cmd/Ctrl+Enter)" disabled={!canSearch} onclick={replaceAll}>
          All
        </button>
      </div>
    </div>
  {/if}
</search>

<style>
  .find-replace-panel {
    position: absolute;
    top: var(--space-8);
    right: var(--space-12);
    /* Responsive: clamp between a usable minimum and a sensible maximum
       instead of a fixed width that overflows narrow panes. */
    width: clamp(320px, 90%, 480px);
    background: var(--color-surface-1);
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-overlay);
    padding: var(--space-4) var(--space-6);
    display: grid;
    gap: var(--space-4);
    z-index: 10;
  }

  .fr-row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .fr-field-group {
    /* Groups the field with its action buttons as a single left-aligned cluster
       so the buttons stay inside the panel (just to the right of the input)
       rather than being pushed against / past the rounded right edge. */
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .fr-chevron {
    width: 20px;
    height: var(--space-12);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--color-text-secondary);
    cursor: pointer;
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    padding: 0;
  }

  .fr-chevron:hover {
    background: var(--color-hover);
    color: var(--color-text-primary);
  }

  .fr-chevron-spacer {
    width: 20px;
    flex-shrink: 0;
  }

  .fr-input {
    /* Grows inside .fr-field-group (which is bounded by the panel's padding) so
       the trailing action buttons always follow the field and stay inside the
       panel instead of being pushed past the rounded right edge. */
    flex: 1 1 160px;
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

  .fr-input:focus {
    border-color: var(--color-accent);
  }

  .fr-input-error {
    border-color: var(--color-danger);
  }

  .fr-counter {
    font-size: var(--font-size-status);
    color: var(--color-text-secondary);
    white-space: nowrap;
    min-width: 44px;
    text-align: right;
    flex-shrink: 0;
  }

  .fr-counter-empty {
    color: var(--color-danger);
  }

  .fr-error {
    margin-left: calc(20px + var(--space-3));
    font-size: var(--font-size-status);
    color: var(--color-danger);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Search controls use the shared .search-control-btn vocabulary (U3.1). */
</style>
