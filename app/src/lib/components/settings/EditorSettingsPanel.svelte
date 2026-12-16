<script lang="ts">
  import type { ExternalFilesSettings } from "../../domain/contracts";
  import { appState } from "../../state/appState";
  import {
    normalizeMaxBinaryOpenAsTextFromKb,
    normalizeMaxOpenWithoutConfirmFromKb,
  } from "./settingsPanelActions";
  import MarkdownSnippetsSettingsPanel from "./MarkdownSnippetsSettingsPanel.svelte";
  import { commandDefinitions } from "../../commands/definitions";
  import {
    currentKeymapPlatform,
    formatBindingForDisplay,
    getEffectiveBinding,
  } from "../../commands/commandBindings";

  const snapshot = $derived($appState);
  // The shortcut as bound on this platform (defaults plus the user's override).
  const completionShortcut = $derived.by(() => {
    const definition = commandDefinitions.find((entry) => entry.id === "edit.triggerCompletion");
    const binding = definition
      ? getEffectiveBinding(definition, snapshot.settings.commandBindingOverrides)?.[
          currentKeymapPlatform()
        ]
      : undefined;
    return binding && binding !== "none" ? formatBindingForDisplay(binding) : null;
  });

  function updateExternalFilesSetting(
    key: keyof ExternalFilesSettings,
    value: boolean | number,
  ): void {
    const current = appState.getSnapshot().settings.externalFiles;
    appState.setExternalFilesSettings({
      ...current,
      [key]: value,
    });
  }

  function updateMaxBinaryOpenAsTextKb(rawValue: string): void {
    const normalizedBytes = normalizeMaxBinaryOpenAsTextFromKb(rawValue);
    if (normalizedBytes === null) {
      return;
    }
    updateExternalFilesSetting("maxBinaryOpenAsTextBytes", normalizedBytes);
  }

  function updateMaxOpenWithoutConfirmKb(rawValue: string): void {
    const normalizedBytes = normalizeMaxOpenWithoutConfirmFromKb(rawValue);
    if (normalizedBytes === null) {
      return;
    }
    updateExternalFilesSetting("maxOpenWithoutConfirmBytes", normalizedBytes);
  }
</script>

<section class="settings-section">
  <h3>Contexts</h3>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.restrictFilesToContext}
      onchange={(event) =>
        appState.setRestrictFilesToContext(
          (event.currentTarget as HTMLInputElement).checked,
        )}
    />
    Restrict files to their context
  </label>
  <p class="settings-section-note">
    When on, files outside the workspace open in a tab group and workspace files stay in workspaces.
    When off, files open in whichever context you are in; each file still has only one tab.
  </p>
</section>

<section class="settings-section">
  <h3>External files</h3>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.externalFiles.watchExternalChanges}
      onchange={(event) =>
        updateExternalFilesSetting(
          "watchExternalChanges",
          (event.currentTarget as HTMLInputElement).checked,
        )}
    />
    Watch external file changes
  </label>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.externalFiles.autoReloadCleanFiles}
      disabled={!snapshot.settings.externalFiles.watchExternalChanges}
      onchange={(event) =>
        updateExternalFilesSetting(
          "autoReloadCleanFiles",
          (event.currentTarget as HTMLInputElement).checked,
        )}
    />
    Reload clean files automatically
  </label>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.externalFiles.checkOnWindowFocus}
      disabled={!snapshot.settings.externalFiles.watchExternalChanges}
      onchange={(event) =>
        updateExternalFilesSetting(
          "checkOnWindowFocus",
          (event.currentTarget as HTMLInputElement).checked,
        )}
    />
    Check when window gains focus
  </label>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.externalFiles.checkOnTabActivate}
      disabled={!snapshot.settings.externalFiles.watchExternalChanges}
      onchange={(event) =>
        updateExternalFilesSetting(
          "checkOnTabActivate",
          (event.currentTarget as HTMLInputElement).checked,
        )}
    />
    Check when tab becomes active
  </label>
  <label class="settings-field">
    <span>Max file size to open without confirmation (KB)</span>
    <input
      type="number"
      min="1"
      max="10240"
      step="1"
      value={Math.round(snapshot.settings.externalFiles.maxOpenWithoutConfirmBytes / 1024)}
      onchange={(event) =>
        updateMaxOpenWithoutConfirmKb((event.currentTarget as HTMLInputElement).value)}
    />
  </label>
  <p class="settings-section-note">
    Text-editor files larger than this limit open a tab with a confirmation step before loading
    contents. The confirmation is shown again after app relaunch.
  </p>
  <label class="settings-field">
    <span>Max binary file size to open as text (KB)</span>
    <input
      type="number"
      min="1"
      max="10240"
      step="1"
      value={Math.round(snapshot.settings.externalFiles.maxBinaryOpenAsTextBytes / 1024)}
      onchange={(event) =>
        updateMaxBinaryOpenAsTextKb((event.currentTarget as HTMLInputElement).value)}
    />
  </label>
  <p class="settings-section-note">
    Non-image binary files larger than this limit show a size notice instead of loading into the
    text editor.
  </p>
</section>

<section class="settings-section">
  <h3>Editor</h3>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.showMinimap}
      onchange={(event) =>
        appState.setShowMinimap((event.currentTarget as HTMLInputElement).checked)}
    />
    Show minimap
  </label>
  <p class="settings-section-note">
    Display a scaled overview of the current file beside the editor. Click or drag it to jump around
    long documents. Applies to code and text editors, not the markdown preview.
  </p>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.showFoldGutter}
      onchange={(event) =>
        appState.setShowFoldGutter((event.currentTarget as HTMLInputElement).checked)}
    />
    Show fold gutter
  </label>
  <p class="settings-section-note">
    Show fold markers beside line numbers. Fold commands remain available when the gutter is hidden.
  </p>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.autoClosePairs}
      onchange={(event) =>
        appState.setAutoClosePairs((event.currentTarget as HTMLInputElement).checked)}
    />
    Auto-close brackets and quotes
  </label>
  <p class="settings-section-note">
    Typing an opener (brackets, parentheses, quotes, backticks) inserts the matching closer and leaves
    the cursor inside. Typing an existing closer steps over it. Emphasis markers are not auto-closed.
  </p>
  <label class="settings-toggle">
    <input
      type="checkbox"
      checked={snapshot.settings.autoSuggest}
      onchange={(event) =>
        appState.setAutoSuggest((event.currentTarget as HTMLInputElement).checked)}
    />
    Suggest words as I type
  </label>
  <p class="settings-section-note">
    When on, completion suggestions appear automatically while typing from words already in the active
    document. Manual completion{completionShortcut ? ` (${completionShortcut})` : ""} works either way. Suggestions never read other files or
    network sources.
  </p>
</section>

<section class="settings-section">
  <h3>Markdown</h3>
  <p class="settings-section-note">
    Initial view applied when opening a markdown file. Each document remembers its own mode after
    you switch it from the editor's mode bar.
  </p>
  <label class="settings-field">
    <span>Default view</span>
    <select
      value={snapshot.settings.defaultMarkdownViewMode}
      onchange={(event) =>
        appState.setDefaultMarkdownViewMode(
          (event.currentTarget as HTMLSelectElement).value as "edit" | "split" | "preview",
        )}
    >
      <option value="edit">Edit</option>
      <option value="split">Split</option>
      <option value="preview">Preview</option>
    </select>
  </label>
</section>

<MarkdownSnippetsSettingsPanel />
