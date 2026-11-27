<script lang="ts">
  import { untrack } from "svelte";
  import type { createPdfPreview, PdfPreviewState } from "../services/pdfPreview";

  let { filePath, version = "", visible = true, active = true }: {
    filePath: string | null;
    version?: string;
    visible?: boolean;
    active?: boolean;
  } = $props();

  let root: HTMLElement;
  let container: HTMLDivElement;
  let pagesElement: HTMLDivElement;
  let searchInput: HTMLInputElement;
  let session = $state<ReturnType<typeof createPdfPreview> | null>(null);
  let viewState = $state<PdfPreviewState>({ page: 1, pages: 0, scale: 1, matches: "", error: "" });
  let query = $state("");

  $effect(() => {
    const path = filePath;
    version;
    const shown = visible;
    if (!shown || !path) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    viewState = { page: 1, pages: 0, scale: 1, matches: "", error: "" };
    query = "";
    void import("../services/pdfPreview").then(({ createPdfPreview }) => {
      if (cancelled) return;
      const next = createPdfPreview(container, pagesElement, path, (patch) => {
        if (!cancelled) Object.assign(viewState, patch);
      });
      session = next;
      dispose = () => next.destroy();
    }).catch(() => {
      if (!cancelled) viewState.error = "Could not load the PDF viewer.";
    });
    return () => {
      cancelled = true;
      dispose?.();
      untrack(() => { session = null; });
    };
  });

  $effect(() => {
    if (!visible || !active) return;
    window.addEventListener("keydown", handleKeydown, true);
    return () => window.removeEventListener("keydown", handleKeydown, true);
  });

  function handleKeydown(event: KeyboardEvent) {
    const target = event.target;
    if (target instanceof HTMLElement && target !== document.body && !root.contains(target)) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      searchInput.focus();
      searchInput.select();
    }
  }
</script>

<section class="pdf-preview" aria-label="PDF preview" bind:this={root}>
  <div class="pdf-toolbar">
    <div class="pdf-controls">
      <button class="btn btn-sm btn-ghost" aria-label="Previous page" disabled={!viewState.pages || viewState.page <= 1} onclick={() => session?.goToPage(viewState.page - 1)}>←</button>
      <label>Page <input aria-label="Page number" type="number" min="1" max={viewState.pages || 1} value={viewState.page} disabled={!viewState.pages} onchange={(event) => {
        session?.goToPage(Number(event.currentTarget.value));
        event.currentTarget.value = String(viewState.page);
      }} /></label>
      <span>/ {viewState.pages}</span>
      <button class="btn btn-sm btn-ghost" aria-label="Next page" disabled={!viewState.pages || viewState.page >= viewState.pages} onclick={() => session?.goToPage(viewState.page + 1)}>→</button>
      <button class="btn btn-sm btn-ghost" aria-label="Zoom out" disabled={!viewState.pages || viewState.scale <= 0.25} onclick={() => session?.zoom(viewState.scale / 1.2)}>−</button>
      <select aria-label="PDF zoom" value={String(Math.round(viewState.scale * 100))} disabled={!viewState.pages} onchange={(event) => session?.zoom(Number(event.currentTarget.value) / 100)}>
        {#each [...new Set([25, 50, 75, 100, 125, 150, 200, 300, 400, Math.round(viewState.scale * 100)])].sort((a, b) => a - b) as percent (percent)}
          <option value={String(percent)}>{percent}%</option>
        {/each}
      </select>
      <button class="btn btn-sm btn-ghost" aria-label="Zoom in" disabled={!viewState.pages || viewState.scale >= 4} onclick={() => session?.zoom(viewState.scale * 1.2)}>+</button>
      <button class="btn btn-sm btn-ghost" disabled={!viewState.pages} onclick={() => session?.zoom("page-width")}>Fit width</button>
    </div>
    <div class="pdf-controls">
      <input class="pdf-search" bind:this={searchInput} aria-label="Search PDF" type="search" placeholder="Search PDF" bind:value={query} disabled={!viewState.pages} oninput={(event) => session?.find(event.currentTarget.value)} onkeydown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); session?.find(query, event.shiftKey, true); }
        if (event.key === "Escape") { query = ""; session?.find(""); }
      }} />
      <button class="btn btn-sm btn-ghost" aria-label="Previous match" disabled={!viewState.pages || !query} onclick={() => session?.find(query, true, true)}>↑</button>
      <button class="btn btn-sm btn-ghost" aria-label="Next match" disabled={!viewState.pages || !query} onclick={() => session?.find(query, false, true)}>↓</button>
      <span class="pdf-matches" role="status">{viewState.matches}</span>
    </div>
  </div>
  <div class="pdf-body">
    {#if !filePath}<p class="pdf-message" role="alert">No file path available for PDF preview.</p>
    {:else if viewState.error}<p class="pdf-message" role="alert">{viewState.error}</p>
    {:else if !viewState.pages}<p class="pdf-message" role="status">Loading PDF…</p>{/if}
    <!-- Scrollable pages must be reachable for keyboard scrolling and selection. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="pdf-scroll" bind:this={container} tabindex="0" role="region" aria-label="PDF pages">
      <div class="pdfViewer" bind:this={pagesElement}></div>
    </div>
  </div>
</section>

<style>
  .pdf-preview { height: 100%; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--color-border-subtle); border-radius: var(--radius-md); overflow: hidden; }
  .pdf-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-8); padding: var(--space-8); background: var(--color-surface-1); border-bottom: 1px solid var(--color-border-subtle); }
  .pdf-controls { display: flex; align-items: center; gap: var(--space-4); flex-wrap: wrap; }
  label { display: flex; align-items: center; gap: var(--space-4); }
  input, select { color: var(--color-text-primary); background: var(--color-surface-0); border: 1px solid var(--color-border-subtle); border-radius: var(--radius-sm); padding: 3px 5px; font: inherit; }
  input[type="number"] { width: 4.5em; }
  .pdf-search { width: 11em; }
  .pdf-matches { font-size: var(--font-size-status); color: var(--color-text-secondary); }
  .pdf-body { flex: 1; min-height: 0; position: relative; background: #525659; }
  .pdf-scroll { position: absolute; inset: 0; overflow: auto; }
  .pdf-message { position: absolute; inset: 0; z-index: 2; padding: var(--space-12); margin: 0; background: var(--color-surface-1); color: var(--color-text-secondary); }
</style>
