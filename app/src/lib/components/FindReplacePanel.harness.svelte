<script lang="ts">
  /** Test-only harness: lets a test issue find requests to a mounted panel. */
  import FindReplacePanel from "./FindReplacePanel.svelte";
  import type { EditorFindRequest } from "../editor/editorToolController";
  import type { EditorCommandRunner } from "../types/editor";

  let {
    runner,
    getSelectionSeed = () => "",
    expose,
  }: {
    runner: EditorCommandRunner;
    getSelectionSeed?: () => string;
    expose: (request: (kind: EditorFindRequest["kind"]) => void) => void;
  } = $props();

  let findQuery = $state("foo");
  let findRequest = $state<EditorFindRequest>({ kind: "focus", nonce: 0 });
  // svelte-ignore state_referenced_locally
  expose((kind) => {
    findRequest = { kind, nonce: findRequest.nonce + 1 };
  });
</script>

<FindReplacePanel
  bind:findQuery
  {findRequest}
  {getSelectionSeed}
  getEditorRunner={() => runner}
/>
