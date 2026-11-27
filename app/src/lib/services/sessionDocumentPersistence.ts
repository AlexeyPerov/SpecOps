import type { ContextSnapshot, DocumentState, WindowSessionSnapshot } from "../domain/contracts";
import { isEphemeralViewTab, removeMatchingTabsFromAllPanes } from "../domain/contracts";
import { isImageFilePath } from "./fileContentKind";
import { statDiskFingerprint } from "./diskFingerprint";
import { shouldGateFileOpenBySize } from "./largeFileOpen";
import { openPath } from "./fileSystem";
import { documentWithOpenedFilePayload } from "../state/appState/documentHelpers";

export function shouldStripDocumentContentForSession(doc: DocumentState): boolean {
  if (doc.contentKind === "image" || doc.contentKind === "pdf" || doc.contentKind === "binary" || doc.contentKind === "large_pending") {
    return true;
  }
  if (doc.filePath && isImageFilePath(doc.filePath) && doc.content.length > 0) {
    return true;
  }
  return false;
}

/**
 * Collapsed copies of clean documents, keyed by the (immutable) source state,
 * so each persist hands out the same object for an unchanged document and
 * per-document work downstream (buffer fingerprints) can be memoized on it.
 */
const collapsedCleanDocuments = new WeakMap<DocumentState, DocumentState>();

/**
 * Collapse clean buffers so session.json does not store the same text twice.
 * On restore, {@link normalizeRestoredDocument} expands empty `savedContent`
 * back to `content` when `isDirty` is false.
 */
export function documentForSessionPersistence(doc: DocumentState): DocumentState {
  if (shouldStripDocumentContentForSession(doc)) {
    const contentKind =
      doc.contentKind === "image" ||
      doc.contentKind === "pdf" ||
      doc.contentKind === "binary" ||
      doc.contentKind === "large_pending"
        ? doc.contentKind
        : doc.filePath && isImageFilePath(doc.filePath)
          ? "image"
          : doc.contentKind;
    return {
      ...doc,
      content: "",
      savedContent: "",
      isDirty: false,
      contentKind,
    };
  }
  if (!doc.isDirty && doc.content === doc.savedContent) {
    let collapsed = collapsedCleanDocuments.get(doc);
    if (!collapsed) {
      collapsed = { ...doc, savedContent: "" };
      collapsedCleanDocuments.set(doc, collapsed);
    }
    return collapsed;
  }
  return doc;
}

/**
 * Drop ephemeral view tabs (Settings/Themes) from a context before it is
 * serialized to session.json. Those are session-only affordances — they must
 * never reopen after a restart; Tasks/Notes tabs are kept like file tabs. Strips them from **every** pane (a view
 * tab may live in a non-active pane in a split layout); each affected pane's
 * `selectedTabId` falls back to its first remaining tab (or null when emptied).
 */
function stripViewTabs(context: ContextSnapshot): ContextSnapshot {
  const stripped = removeMatchingTabsFromAllPanes(context.session.editorLayout, isEphemeralViewTab);
  if (stripped === context.session.editorLayout) {
    return context;
  }
  return {
    ...context,
    session: {
      ...context.session,
      editorLayout: stripped,
    },
  };
}

function stripContextSnapshot(context: ContextSnapshot): ContextSnapshot {
  return {
    ...stripViewTabs(context),
    documents: context.documents.map(documentForSessionPersistence),
  };
}

export function stripWindowSnapshotForSession(
  snapshot: WindowSessionSnapshot,
): WindowSessionSnapshot {
  return {
    ...snapshot,
    tabGroups: snapshot.tabGroups.map((group) => ({
      ...group,
      snapshot: stripContextSnapshot(group.snapshot),
    })),
    workspaces: snapshot.workspaces.map((workspace) => ({
      ...workspace,
      snapshot: stripContextSnapshot(workspace.snapshot),
    })),
  };
}

export function needsDocumentRefreshFromDisk(doc: DocumentState): boolean {
  if (!doc.filePath) {
    return false;
  }
  if (doc.contentKind === "large_pending") {
    return false;
  }
  if (doc.contentKind === "image" || doc.contentKind === "pdf" || doc.contentKind === "binary") {
    return true;
  }
  if (isImageFilePath(doc.filePath)) {
    return true;
  }
  if (doc.content.includes("\0")) {
    return true;
  }
  return false;
}

export async function applyLargeFileConfirmGateOnRestore(
  documentState: DocumentState,
  maxOpenWithoutConfirmBytes: number,
  isFileMissingError: (error: unknown) => boolean,
  preserveRecoveredContent = false,
): Promise<DocumentState> {
  if (!documentState.filePath) {
    return documentState;
  }
  try {
    const fingerprint = await statDiskFingerprint(documentState.filePath);
    if (
      !documentState.isDirty && !preserveRecoveredContent && shouldGateFileOpenBySize(
        documentState.filePath,
        fingerprint.sizeBytes,
        maxOpenWithoutConfirmBytes,
      )
    ) {
      return {
        ...documentState,
        content: "",
        savedContent: "",
        isDirty: false,
        contentKind: "large_pending",
        diskFingerprint: fingerprint,
        fileMissing: false,
      };
    }
    return documentState.fileMissing ? { ...documentState, fileMissing: false } : documentState;
  } catch (error: unknown) {
    if (isFileMissingError(error)) {
      return { ...documentState, fileMissing: true };
    }
    return documentState;
  }
}

function inferredContentKindWhenDiskUnavailable(
  filePath: string,
  doc: DocumentState,
): DocumentState["contentKind"] {
  if (
    doc.contentKind === "image" ||
    doc.contentKind === "pdf" ||
    doc.contentKind === "binary" ||
    doc.contentKind === "large_pending"
  ) {
    return doc.contentKind;
  }
  if (isImageFilePath(filePath)) {
    return "image";
  }
  return "binary";
}

export async function refreshDocumentFromDiskIfNeeded(
  documentState: DocumentState,
  isFileMissingError: (error: unknown) => boolean,
): Promise<DocumentState> {
  if (!needsDocumentRefreshFromDisk(documentState)) {
    return documentState;
  }
  const filePath = documentState.filePath!;
  try {
    const opened = await openPath(filePath);
    return documentWithOpenedFilePayload(
      { ...documentState, fileMissing: false },
      opened.path,
      opened.content,
      opened.contentKind,
      // Carry the freshly-read line ending / BOM so a session-restored
      // document refreshed from disk keeps current encoding metadata instead
      // of stale defaults (which would let the next save convert line endings
      // or drop a BOM).
      { lineEnding: opened.lineEnding, hasBom: opened.hasBom },
    );
  } catch (error: unknown) {
    if (isFileMissingError(error)) {
      return { ...documentState, fileMissing: true };
    }
    const kind = inferredContentKindWhenDiskUnavailable(filePath, documentState);
    if (kind !== "text") {
      return documentWithOpenedFilePayload(documentState, filePath, "", kind);
    }
    return documentState;
  }
}
