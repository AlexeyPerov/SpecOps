import { appState } from "../../state/appState";
import { openVersionControlForActiveContext } from "../../services/versionControlNavigation";
import { createNewWindowWithTransfer } from "../../services/windowManager";
import { requestAppQuit } from "../../services/windowCloseFlow";
import { getSessionActiveTab, tabDocumentId } from "../../domain/contracts";
import { getActiveDocuments, getActiveSession } from "../../state/appState/contextHelpers";
import type { CommandHandlerMap } from "./types";

export const appHandlers: CommandHandlerMap = {
  "app.toggleThemePane": () => {
    appState.openOrFocusViewTab("themes");
  },
  "app.toggleSettings": () => {
    appState.openOrFocusViewTab("settings");
  },
  "app.openWorkspaceManager": () => {
    appState.switchContext(appState.getTargetTabGroupId());
    appState.openOrFocusViewTab("workspace-manager");
  },
  "app.openVersionControl": ({ notify }) => {
    openVersionControlForActiveContext(notify);
  },
  "app.newWindow": async ({ getState, notify }) => {
    const createdWindowId = await createNewWindowWithTransfer(getState(), null);
    if (createdWindowId) {
      notify("Opened new window.");
    } else {
      notify("Failed to open new window.");
    }
  },
  "app.quit": async ({ notify, getWindowId }) => {
    await requestAppQuit({ getWindowId, notify });
  },
  "view.cycleTheme": () => {
    appState.cycleTheme();
  },
  "app.toggleFindReplace": ({ getEditorTools }) => {
    // Find opens or re-focuses (re-seeding from the selection); Escape closes.
    getEditorTools().openOrFocusFind();
  },
  "app.toggleGoTo": ({ getEditorTools }) => {
    getEditorTools().toggle("go-to");
  },
  "app.toggleMarkdownOutline": ({ getEditorTools }) => {
    getEditorTools().toggle("outline");
  },
  "app.focusMarkdownOutline": ({ getEditorTools }) => {
    getEditorTools().open("outline");
  },
  "app.goToHeading": ({ openHeadingJump }) => {
    openHeadingJump?.();
  },
  "app.findInProject": ({ openProjectSearch }) => {
    openProjectSearch?.(false);
  },
  "app.replaceInProject": ({ openProjectSearch }) => {
    openProjectSearch?.(true);
  },
  "app.quickOpenFile": ({ openQuickOpen }) => {
    openQuickOpen?.();
  },
  "app.openCommandPalette": ({ openCommandPalette }) => {
    openCommandPalette?.();
  },
  "view.toggleMarkdownPreview": ({ getState, notify }) => {
    const state = getState();
    if (state.editor.previewMode === "markdown") {
      appState.setPreviewMode("editor");
    }
    const selectedTab = getSessionActiveTab(getActiveSession(state));
    const activeDocumentId = tabDocumentId(selectedTab);
    const activeDocument = activeDocumentId
      ? getActiveDocuments(state).find((document) => document.id === activeDocumentId)
      : undefined;
    if (!activeDocument || activeDocument.language !== "markdown") {
      notify("Markdown preview is only available for markdown files.");
      return;
    }
    const currentMode = activeDocument.markdownViewMode ?? "edit";
    const nextMode = currentMode === "preview" ? "edit" : "preview";
    appState.setDocumentMarkdownViewMode(activeDocument.id, nextMode);
    notify(nextMode === "preview" ? "Markdown preview on." : "Markdown preview off.");
  },
};
