/**
 * Open documents with unsaved edits, as Find in Project sees them: their text
 * in the editor replaces the copy on disk, so search results and Replace All
 * match what is on screen (as other editors do).
 */
import type { AppDomainState, ContextId } from "../domain/contracts";
import { allContextSnapshots } from "../state/appState/contextHelpers";
import { buildReplaceAllChanges, type ReplaceScope, type SearchQuery } from "../editor/searchQuery";
import { applyTextChanges, type TextChange } from "./projectReplacePreview";
import type { EditorHost } from "../types/editor";
import { normalizePathSync } from "./diskFingerprint";
import { isPathUnderRoot } from "./workspacePaths";

export interface UnsavedDocument {
  /** File path of the document (as stored on the document). */
  path: string;
  /** Current editor text (LF line endings, no BOM). */
  content: string;
  contextId: ContextId;
  documentId: string;
}

/**
 * Text documents with unsaved changes whose file lies inside `root`, one per
 * path (the active context's copy first, as other lookups prefer it).
 */
export function collectUnsavedWorkspaceDocuments(
  state: AppDomainState,
  root: string,
): UnsavedDocument[] {
  const seen = new Set<string>();
  const out: UnsavedDocument[] = [];
  for (const { id, snapshot } of allContextSnapshots(state)) {
    for (const document of snapshot.documents) {
      if (!document.isDirty || !document.filePath || document.contentKind !== "text") {
        continue;
      }
      if (!isPathUnderRoot(document.filePath, root)) {
        continue;
      }
      const key = normalizePathSync(document.filePath);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      out.push({ path: document.filePath, content: document.content, contextId: id, documentId: document.id });
    }
  }
  return out;
}

export interface ReplaceInOpenDocumentDeps {
  /** A mounted editor showing the document, if any. */
  getHost: (contextId: ContextId, documentId: string) => EditorHost | null;
  /** Current stored text of the document (null when it is gone). */
  getContent: (contextId: ContextId, documentId: string) => string | null;
  /** Store new text for a document with no mounted editor. */
  setContent: (contextId: ContextId, documentId: string, content: string) => void;
}

/** What a replace inside an open document did. */
export type OpenDocumentReplaceOutcome =
  | {
      ok: true;
      count: number;
      /** Document text after the replace. */
      content: string;
      /** The edits made, as offsets into the previous text. */
      changes: TextChange[];
    }
  /** `stale`: some matches the scope names are gone; nothing was changed. */
  | { ok: false; reason: "gone" | "no-matches" | "stale" };

/**
 * Replace every match (or only those `scope` names) inside an open document
 * without saving it. With a mounted editor the edit goes through the editor
 * (one undoable step); otherwise the stored text is updated and the next
 * editor mount shows it.
 */
export function replaceInOpenDocument(
  contextId: ContextId,
  documentId: string,
  query: SearchQuery,
  deps: ReplaceInOpenDocumentDeps,
  scope?: ReplaceScope,
): OpenDocumentReplaceOutcome {
  const host = deps.getHost(contextId, documentId);
  const hostText = host?.queries.document.getDocumentContent();
  const before = hostText?.ok ? hostText.value : deps.getContent(contextId, documentId);
  if (before === null) {
    return { ok: false, reason: "gone" };
  }
  const { changes, count } = buildReplaceAllChanges(before, query, scope);
  if (scope?.onlyAt && count !== scope.onlyAt.size) {
    return { ok: false, reason: "stale" };
  }
  if (count === 0) {
    return { ok: false, reason: "no-matches" };
  }
  const content = applyTextChanges(before, changes);
  const inEditor = host && hostText?.ok ? host.actions.search.replaceAll(query, scope) : null;
  if (inEditor?.ok) {
    // Same text and query, so the editor makes the same edits.
    return inEditor.value === count
      ? { ok: true, count, content, changes }
      : { ok: false, reason: "stale" };
  }
  deps.setContent(contextId, documentId, content);
  return { ok: true, count, content, changes };
}
