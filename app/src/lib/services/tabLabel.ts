import type { DocumentState, TabState, ViewTabState } from "../domain/contracts";
import { isSessionTab, isViewTab } from "../domain/contracts";
import type { GlobalDocument } from "../domain/projectCatalog";
import { DEFAULT_UNTITLED_TITLE } from "./untitledTitle";
import { tabDocumentFromMap } from "./tabDocumentLookup";

const VIEW_LABELS: Record<ViewTabState["view"], string> = {
  settings: "Settings",
  themes: "Themes",
  "workspace-settings": "Workspace Settings",
  "workspace-manager": "Workspace Manager",
  "version-control": "Version Control",
  "workspace-tasks": "Tasks",
  "workspace-notes": "Notes",
};

/** Label for a view tab; Tasks/Notes views prefer their global document's name. */
export function viewTabLabel(
  tab: ViewTabState,
  catalogDocuments: Readonly<Record<string, GlobalDocument>> | undefined,
): string {
  const label = VIEW_LABELS[tab.view] ?? "Themes";
  if (tab.view !== "workspace-tasks" && tab.view !== "workspace-notes") return label;
  if (!tab.globalDocumentId) return label;
  return catalogDocuments?.[tab.globalDocumentId]?.name ?? label;
}

export interface TabLabelSources {
  documentById: ReadonlyMap<string, DocumentState>;
  sessionTitleById: ReadonlyMap<string, string>;
  draftSessionTitle: string;
  catalogDocuments: Readonly<Record<string, GlobalDocument>> | undefined;
}

/** Plain display name of a tab (no dirty / missing markers). */
export function tabBaseLabel(tab: TabState, sources: TabLabelSources): string {
  if (isSessionTab(tab)) {
    return sources.sessionTitleById.get(tab.sessionId) ?? sources.draftSessionTitle;
  }
  if (isViewTab(tab)) {
    return viewTabLabel(tab, sources.catalogDocuments);
  }
  return tabDocumentFromMap(tab, sources.documentById)?.title ?? DEFAULT_UNTITLED_TITLE;
}
