<script lang="ts">
  import { tick, untrack } from "svelte";
  import DialogShell from "./DialogShell.svelte";
  import type { ProjectSearchResult } from "../services/projectSearch";
  import {
    countDiffLines,
    type FileReplacePlan,
    type ReplaceDiffRow,
  } from "../services/projectReplacePreview";
  import type { ReplacePlanLoad } from "./overlays/overlayHostHandlers";
  import { relativePathFromRoot } from "../services/workspaceTraversal";

  /**
   * Replace preview for Find in Project: the files of the result list on the
   * left (each can be left out), and on the right a diff of the selected file
   * as it is now and after the replace, with the replaced text marked.
   * Confirming replaces in the files that are still ticked.
   */
  interface Props {
    open: boolean;
    workspaceRoot: string | null;
    results: ProjectSearchResult[];
    /** Search and replacement text, for the header. */
    find: string;
    replacement: string;
    /** File to show first (default: the first file). */
    initialPath?: string | null;
    loadPlan: (result: ProjectSearchResult) => Promise<ReplacePlanLoad>;
    onApply: (paths: string[]) => void;
    onCancel: () => void;
  }

  let {
    open,
    workspaceRoot,
    results,
    find,
    replacement,
    initialPath = null,
    loadPlan,
    onApply,
    onCancel,
  }: Props = $props();

  type PlanState =
    | { status: "loading" }
    | { status: "ready"; plan: FileReplacePlan; unsaved: boolean }
    | { status: "error"; reason: string };

  type DiffItem =
    | { kind: "gap"; key: string; line: number }
    | { kind: "row"; key: string; row: ReplaceDiffRow };

  /** Rows drawn per file; a huge replace shows its start and a note. */
  const MAX_PREVIEW_ROWS = 3000;

  let excluded = $state<Set<string>>(new Set());
  let selectedPath = $state<string | null>(null);
  let plans = $state<Map<string, PlanState>>(new Map());
  let listEl = $state<HTMLDivElement | null>(null);
  let diffEl = $state<HTMLDivElement | null>(null);
  /** Bumped on every opening so loads from an earlier one are dropped. */
  let session = 0;

  const includedResults = $derived(results.filter((result) => !excluded.has(result.path)));
  const includedMatches = $derived(
    includedResults.reduce((total, result) => total + result.matches.length, 0),
  );
  const selectedIndex = $derived(results.findIndex((result) => result.path === selectedPath));
  const selectedPlan = $derived(selectedPath ? plans.get(selectedPath) ?? null : null);
  const selectedParts = $derived(selectedPath ? splitPath(selectedPath) : null);
  const diffCounts = $derived(
    selectedPlan?.status === "ready" ? countDiffLines(selectedPlan.plan.hunks) : null,
  );
  const diffItems = $derived.by((): { items: DiffItem[]; hidden: number } => {
    if (selectedPlan?.status !== "ready") {
      return { items: [], hidden: 0 };
    }
    const items: DiffItem[] = [];
    let total = 0;
    selectedPlan.plan.hunks.forEach((hunk, hunkIndex) => {
      if (hunkIndex > 0) {
        items.push({ kind: "gap", key: `gap-${hunkIndex}`, line: hunk.oldStart });
      }
      hunk.rows.forEach((row, rowIndex) => {
        total += 1;
        if (total <= MAX_PREVIEW_ROWS) {
          items.push({ kind: "row", key: `${hunkIndex}-${rowIndex}`, row });
        }
      });
    });
    return { items, hidden: Math.max(0, total - MAX_PREVIEW_ROWS) };
  });

  function splitPath(path: string): { name: string; dir: string } {
    const relative = workspaceRoot ? relativePathFromRoot(path, workspaceRoot) : path;
    const slash = relative.lastIndexOf("/");
    return slash >= 0
      ? { name: relative.slice(slash + 1), dir: relative.slice(0, slash) }
      : { name: relative, dir: "" };
  }

  function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }

  function setPlan(path: string, state: PlanState): void {
    const next = new Map(plans);
    next.set(path, state);
    plans = next;
  }

  async function ensurePlan(path: string): Promise<void> {
    if (plans.has(path)) return;
    const result = results.find((candidate) => candidate.path === path);
    if (!result) return;
    const token = session;
    setPlan(path, { status: "loading" });
    let load: ReplacePlanLoad;
    try {
      load = await loadPlan(result);
    } catch (error: unknown) {
      load = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (token !== session) return;
    setPlan(path, load.ok
      ? { status: "ready", plan: load.plan, unsaved: load.unsaved }
      : { status: "error", reason: load.reason });
  }

  // Each opening starts fresh: every file ticked, nothing loaded yet.
  $effect(() => {
    if (!open) return;
    untrack(() => {
      session += 1;
      excluded = new Set();
      plans = new Map();
      selectedPath = initialPath && results.some((result) => result.path === initialPath)
        ? initialPath
        : results[0]?.path ?? null;
      void tick().then(() => {
        listEl?.focus();
        listEl?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView?.({ block: "nearest" });
      });
    });
  });

  // Load the selected file's diff and show it from the top.
  $effect(() => {
    const path = selectedPath;
    if (!open || !path) return;
    untrack(() => {
      void ensurePlan(path);
      if (diffEl) diffEl.scrollTop = 0;
    });
  });

  function select(index: number): void {
    const result = results[Math.max(0, Math.min(results.length - 1, index))];
    if (!result) return;
    selectedPath = result.path;
    void tick().then(() => {
      listEl?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView?.({ block: "nearest" });
    });
  }

  function toggle(path: string): void {
    const next = new Set(excluded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    excluded = next;
  }

  function setAll(included: boolean): void {
    excluded = included ? new Set() : new Set(results.map((result) => result.path));
  }

  function apply(): void {
    if (includedResults.length === 0) return;
    onApply(includedResults.map((result) => result.path));
  }

  function handleListKeydown(event: KeyboardEvent): void {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        select(selectedIndex + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        select(selectedIndex - 1);
        break;
      case "Home":
        event.preventDefault();
        select(0);
        break;
      case "End":
        event.preventDefault();
        select(results.length - 1);
        break;
      case " ":
        event.preventDefault();
        if (selectedPath) toggle(selectedPath);
        break;
    }
  }

  function handlePanelKeydown(event: KeyboardEvent): void {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      apply();
    }
  }

  function optionId(index: number): string {
    return `replace-preview-file-${index}`;
  }
</script>

<DialogShell
  {open}
  title="Replace Preview"
  width={1100}
  onDismiss={onCancel}
  panelClass="replace-preview-panel"
>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="rp-layout" onkeydown={handlePanelKeydown}>
    <p class="rp-query">
      <span class="rp-query-old">{find}</span>
      <span class="rp-query-arrow" aria-hidden="true">→</span>
      {#if replacement}
        <span class="rp-query-new">{replacement}</span>
      {:else}
        <span class="rp-query-empty">nothing (the matches are deleted)</span>
      {/if}
    </p>

    <div class="rp-body">
      <div class="rp-files-column">
        <div class="rp-files-toolbar">
          <span>{plural(results.length, "file")}</span>
          <button type="button" class="rp-link" onclick={() => setAll(true)} disabled={excluded.size === 0}>All</button>
          <button type="button" class="rp-link" onclick={() => setAll(false)} disabled={excluded.size === results.length}>None</button>
        </div>
        <div
          class="rp-files"
          role="listbox"
          aria-label="Files to replace in (Space leaves a file out)"
          tabindex="0"
          aria-activedescendant={selectedIndex >= 0 ? optionId(selectedIndex) : undefined}
          bind:this={listEl}
          onkeydown={handleListKeydown}
        >
          {#each results as result, index (result.path)}
            {@const parts = splitPath(result.path)}
            {@const included = !excluded.has(result.path)}
            <!-- Keys are handled by the listbox (active-descendant pattern). -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              id={optionId(index)}
              class="rp-file"
              class:rp-file-selected={result.path === selectedPath}
              class:rp-file-excluded={!included}
              role="option"
              tabindex="-1"
              aria-selected={result.path === selectedPath}
              title={result.path}
              onclick={() => select(index)}
            >
              <input
                type="checkbox"
                tabindex="-1"
                checked={included}
                aria-label={`Replace in ${parts.name}`}
                onclick={(event) => event.stopPropagation()}
                onchange={() => toggle(result.path)}
              />
              <span class="rp-file-text">
                <span class="rp-file-name">{parts.name}</span>{#if result.unsaved}<span
                    class="rp-unsaved"
                    title="Unsaved changes: replaced in the editor, stays unsaved"
                    aria-label="unsaved"
                  >●</span>{/if}
                {#if parts.dir}<span class="rp-file-dir">{parts.dir}</span>{/if}
              </span>
              <span class="rp-file-count">{result.matches.length}</span>
            </div>
          {/each}
        </div>
      </div>

      <section class="rp-diff" aria-label="Changes in the selected file">
        {#if selectedParts}
          <header class="rp-diff-header">
            <span class="rp-diff-title" title={selectedPath}>
              {selectedParts.dir ? `${selectedParts.dir}/` : ""}<strong>{selectedParts.name}</strong>
            </span>
            {#if selectedPlan?.status === "ready" && selectedPlan.unsaved}
              <span class="rp-diff-badge">unsaved — changed in the editor</span>
            {/if}
            {#if diffCounts}
              <span class="rp-diff-counts">
                <span class="rp-count-removed">−{diffCounts.removed}</span>
                <span class="rp-count-added">+{diffCounts.added}</span>
              </span>
            {/if}
            {#if selectedPath && excluded.has(selectedPath)}
              <span class="rp-diff-badge">left out</span>
            {/if}
          </header>
        {/if}
        <div class="rp-diff-scroll" bind:this={diffEl}>
          {#if !selectedPlan || selectedPlan.status === "loading"}
            <p class="rp-diff-state">Loading…</p>
          {:else if selectedPlan.status === "error"}
            <p class="rp-diff-state rp-diff-error">{selectedPlan.reason}</p>
          {:else if selectedPlan.plan.hunks.length === 0}
            <p class="rp-diff-state">The replacement is the same text: this file does not change.</p>
          {:else}
            <div class="rp-diff-table" class:rp-diff-table-excluded={selectedPath !== null && excluded.has(selectedPath)}>
              {#each diffItems.items as item (item.key)}
                {#if item.kind === "gap"}
                  <div class="rp-row rp-row-gap" aria-hidden="true">
                    <span class="rp-gutter"></span><span class="rp-gutter"></span><span class="rp-sign"></span>
                    <span class="rp-code">⋯ line {item.line}</span>
                  </div>
                {:else}
                  <div class={`rp-row rp-row-${item.row.kind}`}>
                    <span class="rp-gutter">{item.row.oldLine ?? ""}</span>
                    <span class="rp-gutter">{item.row.newLine ?? ""}</span>
                    <span class="rp-sign">{item.row.kind === "removed" ? "−" : item.row.kind === "added" ? "+" : ""}</span>
                    <span class="rp-code">{#each item.row.segments as segment, segmentIndex (segmentIndex)}{#if segment.changed}<mark
                          class="rp-mark">{segment.text}</mark>{:else}{segment.text}{/if}{/each}</span>
                  </div>
                {/if}
              {/each}
              {#if diffItems.hidden > 0}
                <p class="rp-diff-state">{plural(diffItems.hidden, "more line")} not shown.</p>
              {/if}
            </div>
          {/if}
        </div>
      </section>
    </div>
  </div>

  {#snippet actions()}
    {#if includedResults.some((result) => result.unsaved)}
      <span class="rp-footnote">Files marked ● are changed in the editor and stay unsaved.</span>
    {/if}
    <button type="button" class="btn btn-secondary" onclick={() => onCancel()}>Cancel</button>
    <button
      type="button"
      class="btn btn-primary"
      title="Replace in the ticked files (Cmd/Ctrl+Enter)"
      disabled={includedResults.length === 0}
      data-replace-preview-apply
      onclick={apply}
    >
      Replace {includedMatches} match{includedMatches === 1 ? "" : "es"} in {plural(includedResults.length, "file")}
    </button>
  {/snippet}
</DialogShell>

<style>
  :global(.replace-preview-panel) {
    height: min(760px, calc(100vh - 2 * var(--space-12)));
    overflow: hidden !important;
  }

  .rp-layout {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }

  .rp-query {
    margin: 0;
    display: flex;
    align-items: baseline;
    gap: var(--space-4);
    min-width: 0;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 12px;
    color: var(--color-text-secondary);
  }

  .rp-query-old,
  .rp-query-new {
    padding: 1px var(--space-2);
    border-radius: var(--radius-sm);
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 45%;
  }

  .rp-query-old {
    background: color-mix(in srgb, var(--color-diff-removed) 16%, transparent);
    color: var(--color-diff-removed);
    text-decoration: line-through;
  }

  .rp-query-new {
    background: color-mix(in srgb, var(--color-diff-added) 16%, transparent);
    color: var(--color-diff-added);
  }

  .rp-query-empty {
    font-family: inherit;
    font-style: italic;
  }

  .rp-body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(200px, 30%) 1fr;
    gap: var(--space-6);
  }

  .rp-files-column {
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .rp-files-toolbar {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    padding: var(--space-2) var(--space-4);
    border-bottom: 1px solid var(--color-border-subtle);
    font-size: 11px;
    color: var(--color-text-secondary);
  }

  .rp-files-toolbar span {
    flex: 1;
  }

  .rp-link {
    border: none;
    background: none;
    padding: 0;
    font: inherit;
    color: var(--color-accent);
    cursor: pointer;
  }

  .rp-link:disabled {
    color: var(--color-text-secondary);
    opacity: 0.5;
    cursor: default;
  }

  .rp-files {
    flex: 1;
    min-height: 0;
    overflow: auto;
    outline: none;
  }

  .rp-files:focus-visible .rp-file-selected {
    outline: 1px solid var(--color-accent);
    outline-offset: -1px;
  }

  .rp-file {
    display: flex;
    align-items: center;
    gap: var(--space-4);
    padding: 3px var(--space-4);
    font-size: 12px;
    cursor: pointer;
  }

  .rp-file:hover {
    background: var(--color-hover);
  }

  .rp-file-selected,
  .rp-file-selected:hover {
    background: color-mix(in srgb, var(--color-accent) 16%, transparent);
  }

  .rp-file input {
    margin: 0;
    flex-shrink: 0;
  }

  .rp-file-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rp-file-excluded .rp-file-text {
    opacity: 0.5;
    text-decoration: line-through;
  }

  .rp-file-name {
    color: var(--color-text-primary);
  }

  .rp-unsaved {
    margin-left: var(--space-2);
    color: var(--color-accent);
    font-size: 10px;
  }

  .rp-file-dir {
    margin-left: var(--space-4);
    color: var(--color-text-secondary);
    font-size: 11px;
  }

  .rp-file-count {
    flex-shrink: 0;
    min-width: 2ch;
    padding: 0 var(--space-3);
    border-radius: 999px;
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
    font-size: 11px;
    text-align: center;
  }

  .rp-diff {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--color-border-subtle);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .rp-diff-header {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    padding: var(--space-3) var(--space-6);
    border-bottom: 1px solid var(--color-border-subtle);
    font-size: 12px;
  }

  .rp-diff-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--color-text-secondary);
    font-family: var(--font-mono, ui-monospace, monospace);
  }

  .rp-diff-title strong {
    color: var(--color-text-primary);
    font-weight: 600;
  }

  .rp-diff-badge {
    flex-shrink: 0;
    padding: 0 var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
    font-size: 11px;
  }

  .rp-diff-counts {
    flex-shrink: 0;
    display: flex;
    gap: var(--space-3);
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 11px;
    font-weight: 600;
  }

  .rp-count-removed {
    color: var(--color-diff-removed);
  }

  .rp-count-added {
    color: var(--color-diff-added);
  }

  .rp-diff-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .rp-diff-state {
    margin: 0;
    padding: var(--space-10) var(--space-8);
    text-align: center;
    font-size: 12px;
    color: var(--color-text-secondary);
  }

  .rp-diff-error {
    color: var(--color-danger);
  }

  .rp-diff-table {
    display: flex;
    flex-direction: column;
    min-width: 100%;
    width: max-content;
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: 12px;
    line-height: 1.5;
  }

  .rp-diff-table-excluded {
    opacity: 0.45;
  }

  .rp-row {
    display: flex;
    align-items: flex-start;
  }

  .rp-gutter {
    flex-shrink: 0;
    min-width: 4ch;
    padding: 0 var(--space-2);
    text-align: right;
    color: var(--color-text-secondary);
    opacity: 0.7;
    user-select: none;
  }

  .rp-sign {
    flex-shrink: 0;
    width: 2ch;
    text-align: center;
    user-select: none;
  }

  .rp-code {
    flex: 1;
    padding-right: var(--space-6);
    white-space: pre;
    color: var(--color-text-primary);
  }

  .rp-row-removed {
    background: color-mix(in srgb, var(--color-diff-removed) 10%, transparent);
  }

  .rp-row-removed .rp-sign,
  .rp-row-removed .rp-gutter {
    color: var(--color-diff-removed);
  }

  .rp-row-added {
    background: color-mix(in srgb, var(--color-diff-added) 10%, transparent);
  }

  .rp-row-added .rp-sign,
  .rp-row-added .rp-gutter {
    color: var(--color-diff-added);
  }

  .rp-mark {
    border-radius: 2px;
    color: inherit;
  }

  .rp-row-removed .rp-mark {
    background: color-mix(in srgb, var(--color-diff-removed) 35%, transparent);
    text-decoration: line-through;
    text-decoration-color: color-mix(in srgb, var(--color-diff-removed) 70%, transparent);
  }

  .rp-row-added .rp-mark {
    background: color-mix(in srgb, var(--color-diff-added) 35%, transparent);
  }

  .rp-row-gap {
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
  }

  .rp-row-gap .rp-code {
    color: var(--color-text-secondary);
    font-style: italic;
  }

  .rp-footnote {
    margin-right: auto;
    align-self: center;
    font-size: 11px;
    color: var(--color-text-secondary);
  }
</style>
