<script lang="ts">
  /**
   * Test-only harness: renders ProjectSearchPanel with results held in local
   * state so a test can stream in new result sets (as a running scan does).
   */
  import ProjectSearchPanel from "./ProjectSearchPanel.svelte";
  import type { ProjectSearchResult } from "../services/projectSearch";

  let {
    initialResults,
    expose,
  }: {
    initialResults: ProjectSearchResult[];
    expose: (setResults: (next: ProjectSearchResult[]) => void) => void;
  } = $props();

  let results = $state<ProjectSearchResult[]>([]);
  $effect.pre(() => {
    results = initialResults;
  });
  // svelte-ignore state_referenced_locally
  expose((next) => {
    results = next;
  });
</script>

<ProjectSearchPanel workspaceRoot="/ws" query="foo" running={true} {results} />
