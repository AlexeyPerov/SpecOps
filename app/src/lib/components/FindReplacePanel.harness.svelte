<script lang="ts">
  /** Test-only harness: lets a test issue find requests to a mounted panel. */
  import FindReplacePanel from "./FindReplacePanel.svelte";
  import type { EditorFindRequest } from "../editor/editorToolController";
  import type { EditorCommandRunner } from "../types/editor";

  let {
    runner,
    getSelectionSeed = () => "",
    expose,
    exposeTarget,
    subscribeTargetChanges = null,
  }: {
    runner: EditorCommandRunner;
    getSelectionSeed?: () => string;
    expose: (request: (kind: EditorFindRequest["kind"]) => void) => void;
    /** Lets a test switch the searched target (another document). */
    exposeTarget?: (setTarget: (key: string) => void) => void;
    subscribeTargetChanges?: ((listener: () => void) => () => void) | null;
  } = $props();

  let findQuery = $state("foo");
  let findRequest = $state<EditorFindRequest>({ kind: "focus", nonce: 0 });
  let targetKey = $state("doc-a:editor");
  // svelte-ignore state_referenced_locally
  expose((kind) => {
    findRequest = { kind, nonce: findRequest.nonce + 1 };
  });
  // svelte-ignore state_referenced_locally
  exposeTarget?.((key) => {
    targetKey = key;
  });
</script>

<FindReplacePanel
  bind:findQuery
  {findRequest}
  {getSelectionSeed}
  getEditorRunner={() => runner}
  {targetKey}
  {subscribeTargetChanges}
/>
