import { open, save } from "@tauri-apps/plugin-dialog";
import { exists, readDir, readFile, readTextFile, rename, stat } from "@tauri-apps/plugin-fs";
import { atomicWriteTextFile } from "./atomicWrite";
import type { FileContentKind } from "./fileContentKind";
import { inferFileContentKind, isPdfFilePath } from "./fileContentKind";
import { join } from "@tauri-apps/api/path";
import type { DiskFingerprint } from "../domain/contracts";
import type { WorkspaceAccessStatus } from "../ai/capabilities";
import {
  fingerprintFromStat,
  fingerprintFromWrittenBytes,
  normalizePathForStorage,
  normalizePathSync,
  statDiskFingerprintWithContent,
} from "./diskFingerprint";
import { shouldGateFileOpenBySize } from "./largeFileOpen";
import { beginSaveInFlight, clearSaveInFlight, recordWriteFingerprint } from "./externalFileChanges";
import { appState } from "../state/appState";
import { ensureSpecOpsDataDir } from "./appDataDir";
import { logDiagnostic } from "./logging";
import {
  DEFAULT_MAX_BINARY_OPEN_AS_TEXT_BYTES,
  resolveBinaryFileOpen,
} from "./binaryFileOpen";
import type { DocumentLineEnding } from "./textEncoding";
import { decodeTextFile, encodeTextFile } from "./textEncoding";

export interface OpenedFile {
  path: string;
  /** LF-normalized, BOM-stripped content. Empty for image/binary kinds. */
  content: string;
  sizeBytes: number;
  contentKind: FileContentKind;
  /** Fingerprint of the bytes that were read (includes content hash). */
  fingerprint: DiskFingerprint;
  /**
   * On-disk line ending, restored on write. Absent for non-text kinds.
   * The editor always works in LF; this is what converts back.
   */
  lineEnding?: DocumentLineEnding;
  /** True when the file began with a UTF-8 BOM, which is restored on write. */
  hasBom?: boolean;
}

export interface FileSavePayload {
  path: string;
  /** LF-normalized content straight from the editor. */
  content: string;
  /** Line ending to write. Defaults to LF when the caller has no document metadata. */
  lineEnding?: DocumentLineEnding;
  /** Whether to re-emit a UTF-8 BOM. Defaults to false. */
  hasBom?: boolean;
}

interface WorkspaceAccessSnapshot {
  version: 1;
  updatedAt: string;
  allowedWorkspaceRoots: string[];
}

const WORKSPACE_ACCESS_FILE = "workspace-access.json";

/**
 * In-process memo of roots that have already passed `ensureWorkspaceReadAccess`.
 *
 * The workspace-access JSON is append-only (a root once granted stays granted),
 * so a `readDir` + JSON read-modify-write on every workspace switch is pure
 * waste for revisited roots. Once a root has been confirmed readable in this
 * process, subsequent switches return `"ready"` without touching disk or the
 * JSON file. Cleared only by process restart.
 */
const grantedWorkspaceRoots = new Set<string>();

async function getWorkspaceAccessFilePath(): Promise<string> {
  const dataDir = await ensureSpecOpsDataDir();
  return join(dataDir, WORKSPACE_ACCESS_FILE);
}

async function readWorkspaceAccessSnapshot(): Promise<WorkspaceAccessSnapshot | null> {
  try {
    const path = await getWorkspaceAccessFilePath();
    const raw = await readTextFile(path);
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      updatedAt?: unknown;
      allowedWorkspaceRoots?: unknown;
    };
    if (
      parsed.version !== 1 ||
      typeof parsed.updatedAt !== "string" ||
      !Array.isArray(parsed.allowedWorkspaceRoots)
    ) {
      return null;
    }
    const allowedWorkspaceRoots = parsed.allowedWorkspaceRoots.filter(
      (entry): entry is string => typeof entry === "string",
    );
    return {
      version: 1,
      updatedAt: parsed.updatedAt,
      allowedWorkspaceRoots,
    };
  } catch {
    return null;
  }
}

async function writeWorkspaceAccessSnapshot(snapshot: WorkspaceAccessSnapshot): Promise<void> {
  const path = await getWorkspaceAccessFilePath();
  await atomicWriteTextFile(path, JSON.stringify(snapshot, null, 2));
}

async function rememberWorkspaceReadAccess(normalizedRootPath: string): Promise<void> {
  const snapshot = (await readWorkspaceAccessSnapshot()) ?? {
    version: 1 as const,
    updatedAt: new Date().toISOString(),
    allowedWorkspaceRoots: [],
  };
  if (snapshot.allowedWorkspaceRoots.includes(normalizedRootPath)) {
    return;
  }
  snapshot.allowedWorkspaceRoots = [...snapshot.allowedWorkspaceRoots, normalizedRootPath];
  snapshot.updatedAt = new Date().toISOString();
  await writeWorkspaceAccessSnapshot(snapshot);
}

export async function readAllowedWorkspaceRoots(): Promise<string[]> {
  const snapshot = await readWorkspaceAccessSnapshot();
  if (!snapshot) {
    return [];
  }
  return snapshot.allowedWorkspaceRoots.map((path) => normalizePathSync(path));
}

/**
 * Lightweight read probe without persisting allowed roots (for polling / FS hooks).
 *
 * Intentionally hits disk on every call — this probe exists to *detect* blocked
 * access (e.g. a drive unmounted, permission revoked), so it must not be memoized
 * via `grantedWorkspaceRoots` like `ensureWorkspaceReadAccess`. It is called from
 * the project-tree root-load path on session-tab activation, not on every switch.
 */
export async function probeWorkspaceReadAccess(rootPath: string): Promise<WorkspaceAccessStatus> {
  const storageRootPath = normalizePathForStorage(rootPath);
  try {
    await readDir(storageRootPath);
    return "ready";
  } catch {
    return "blocked";
  }
}

export async function ensureWorkspaceReadAccess(rootPath: string): Promise<WorkspaceAccessStatus> {
  const storageRootPath = normalizePathForStorage(rootPath);
  // A root confirmed readable earlier in this process is still readable — skip
  // the redundant `readDir` and the workspace-access JSON read-modify-write
  // that fired on every workspace switch. The JSON is append-only, so this
  // memoization cannot drop a revocation that happened mid-session (there is
  // no such code path).
  if (grantedWorkspaceRoots.has(storageRootPath)) {
    return "ready";
  }
  try {
    await readDir(storageRootPath);
    await rememberWorkspaceReadAccess(storageRootPath);
    grantedWorkspaceRoots.add(storageRootPath);
    return "ready";
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await logDiagnostic({
      level: "warn",
      source: "frontend",
      timestamp: new Date().toISOString(),
      message: "workspace read access preparation failed",
      metadata: {
        rootPath: storageRootPath,
        reason: message,
      },
    });
    return "blocked";
  }
}

export async function openFileDialog(): Promise<OpenedFile | null> {
  const workspaceRoot = appState.getWorkspaceRoot();
  const selectedPath = await open({
    title: "Open File",
    multiple: false,
    directory: false,
    defaultPath: workspaceRoot ?? undefined,
  });
  if (!selectedPath || Array.isArray(selectedPath)) {
    return null;
  }
  return openPath(selectedPath);
}

export async function openFolderDialog(defaultPath?: string | null): Promise<string | null> {
  const selectedPath = await open({
    title: "Open Folder",
    multiple: false,
    directory: true,
    defaultPath: defaultPath ?? undefined,
  });
  if (!selectedPath || Array.isArray(selectedPath)) {
    return null;
  }
  return selectedPath;
}

/** Options controlling how editor content is serialized back to disk. */
export type TextEncodeOptions = {
  lineEnding?: DocumentLineEnding;
  hasBom?: boolean;
};

function encodeForDisk(content: string, options?: TextEncodeOptions): string {
  return encodeTextFile(content, {
    lineEnding: options?.lineEnding ?? "lf",
    hasBom: options?.hasBom ?? false,
  });
}

/**
 * Per-path save serialization (H26). `dispatchCommand` is fire-and-forget, so
 * two rapid Cmd+S runs can overlap; without a queue save A's cleanup races
 * save B's write and a watcher event can observe a half-written file. Entries
 * are pruned once the last queued write for a path settles.
 */
const writeQueueByPath = new Map<string, Promise<void>>();

function withPathWriteQueue<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const key = normalizePathSync(path);
  const previous = writeQueueByPath.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  writeQueueByPath.set(key, settled);
  void settled.then(() => {
    if (writeQueueByPath.get(key) === settled) {
      writeQueueByPath.delete(key);
    }
  });
  return run;
}

export async function saveFile(payload: FileSavePayload): Promise<DiskFingerprint> {
  // Serialize writes per path, and mark the save as in-flight around the
  // write so a watcher event landing between the disk write and the
  // fingerprint record is recognized as the app's own write (self-echo) and
  // does not trigger a reload or prompt.
  return withPathWriteQueue(payload.path, async () => {
    beginSaveInFlight(payload.path);
    try {
      const encoded = encodeForDisk(payload.content, payload);
      await atomicWriteTextFile(payload.path, encoded);
      const fingerprint = await fingerprintFromWrittenBytes(
        payload.path,
        new TextEncoder().encode(encoded),
      );
      recordWriteFingerprint(payload.path, fingerprint);
      return fingerprint;
    } finally {
      clearSaveInFlight(payload.path);
    }
  });
}

export async function saveFileAs(
  content: string,
  defaultPath?: string | null,
  encodeOptions?: TextEncodeOptions,
): Promise<{ path: string; fingerprint: DiskFingerprint } | null> {
  const selectedPath = await save({
    title: "Save File As",
    defaultPath: defaultPath ?? undefined,
  });
  if (!selectedPath) {
    return null;
  }
  return withPathWriteQueue(selectedPath, async () => {
    beginSaveInFlight(selectedPath);
    try {
      const encoded = encodeForDisk(content, encodeOptions);
      await atomicWriteTextFile(selectedPath, encoded);
      const fingerprint = await fingerprintFromWrittenBytes(
        selectedPath,
        new TextEncoder().encode(encoded),
      );
      recordWriteFingerprint(selectedPath, fingerprint);
      return { path: selectedPath, fingerprint };
    } finally {
      clearSaveInFlight(selectedPath);
    }
  });
}

/** What is on disk at `path`, or null when it cannot be read. */
export async function statPathKind(path: string): Promise<"file" | "directory" | "missing" | null> {
  try {
    if (!(await exists(path))) {
      return "missing";
    }
    return (await stat(path)).isDirectory ? "directory" : "file";
  } catch {
    return null;
  }
}

export async function renameFile(oldPath: string): Promise<string | null> {
  const selectedPath = await save({
    title: "Rename File",
    defaultPath: oldPath,
  });
  if (!selectedPath || selectedPath === oldPath) {
    return null;
  }
  await rename(oldPath, selectedPath);
  return selectedPath;
}

export interface OpenPathOptions {
  maxBinaryOpenAsTextBytes?: number;
}

export async function openPath(path: string, options?: OpenPathOptions): Promise<OpenedFile> {
  const maxOpenWithoutConfirmBytes =
    appState.getSnapshot().settings.externalFiles.maxOpenWithoutConfirmBytes;
  const initialStat = await stat(path);
  const sizeBytes = initialStat.size;
  const statOnlyFingerprint = fingerprintFromStat(initialStat);
  if (isPdfFilePath(path) || shouldGateFileOpenBySize(path, sizeBytes, maxOpenWithoutConfirmBytes)) {
    const contentKind = inferFileContentKind(path, new Uint8Array());
    return {
      path,
      content: "",
      sizeBytes,
      contentKind,
      fingerprint: statOnlyFingerprint,
    };
  }

  // Stat → read → re-stat so the fingerprint belongs to the bytes we decoded,
  // not to a write that landed between the read and a later metadata-only stat.
  const { fingerprint, bytes } = await statDiskFingerprintWithContent(path, readFile);
  const contentKind = inferFileContentKind(path, bytes);
  if (contentKind === "image" || contentKind === "pdf") {
    return {
      path,
      content: "",
      sizeBytes,
      contentKind,
      fingerprint,
    };
  }
  if (contentKind === "binary") {
    const maxBinaryOpenAsTextBytes =
      options?.maxBinaryOpenAsTextBytes ??
      appState.getSnapshot().settings.externalFiles.maxBinaryOpenAsTextBytes ??
      DEFAULT_MAX_BINARY_OPEN_AS_TEXT_BYTES;
    const resolved = resolveBinaryFileOpen(sizeBytes, maxBinaryOpenAsTextBytes);
    if (resolved.contentKind !== "text") {
      return {
        path,
        content: "",
        sizeBytes,
        contentKind: resolved.contentKind,
        fingerprint,
      };
    }
    // Small enough to show as text, but only if it really is UTF-8 text. Byte-sniffing
    // flagged it as binary, so a strict decode is the deciding vote: anything that
    // fails stays `binary` (non-editable) rather than becoming an editable buffer full
    // of U+FFFD that Cmd+S would write over the original bytes.
    const decoded = decodeTextFile(bytes);
    if (!decoded) {
      return { path, content: "", sizeBytes, contentKind: "binary", fingerprint };
    }
    return {
      path,
      content: decoded.content,
      sizeBytes,
      contentKind: "text",
      fingerprint,
      lineEnding: decoded.lineEnding,
      hasBom: decoded.hasBom,
    };
  }
  const decoded = decodeTextFile(bytes);
  if (!decoded) {
    // Passed the heuristic sniff but is not valid UTF-8 (e.g. Latin-1 or UTF-16
    // without NUL runs in its first 8 KiB). Open read-only rather than lossily.
    return { path, content: "", sizeBytes, contentKind: "binary", fingerprint };
  }
  return {
    path,
    content: decoded.content,
    sizeBytes,
    contentKind: "text",
    fingerprint,
    lineEnding: decoded.lineEnding,
    hasBom: decoded.hasBom,
  };
}
