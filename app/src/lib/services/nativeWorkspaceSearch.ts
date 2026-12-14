/**
 * Find in Project through the native search engine (a parallel,
 * `.gitignore`-aware walk in the Rust backend), streaming per-file results.
 *
 * Applies the same file policy as the JavaScript scan: the catalog's skipped
 * names and folders, non-text extensions, the 4 MB size cap, the match limit,
 * "files to include / exclude" and the ignore-files toggle. Patterns the
 * native engine cannot express come back as `unsupported` so the caller can
 * use the JavaScript engine instead.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { SearchQuery } from "../editor/searchQuery";
import { NON_TEXT_EXTENSIONS } from "./fileContentKind";
import { compileSearchGlobSources } from "./ignorePatterns";
import { jsRegexToNative } from "./nativeSearchPattern";
import { normalizePathForStorage } from "./diskFingerprint";
import {
  MAX_SEARCH_FILE_BYTES,
  MAX_SEARCH_TOTAL_MATCHES,
  compareSearchResultPaths,
  type ProjectSearchResult,
} from "./projectSearch";
import { CATALOG_SKIPPED_NAMES, SKIPPED_DIRECTORY_NAMES } from "./workspaceTraversal";

interface NativeSearchRequest {
  root: string;
  pattern: string;
  isRegex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  include: string[];
  exclude: string[];
  useIgnoreFiles: boolean;
  skipNames: string[];
  skipDirNames: string[];
  skipExtensions: string[];
  maxFileBytes: number;
  maxMatches: number;
}

type NativeSearchEvent =
  | { kind: "files"; results: ProjectSearchResult[] }
  | { kind: "progress"; scanned: number };

interface NativeSearchSummary {
  scannedFiles: number;
  skippedLarge: number;
  skippedBinary: number;
  unreadableFiles: number;
  totalMatches: number;
  truncated: boolean;
  cancelled: boolean;
  elapsedMs: number;
}

export interface NativeSearchOptions {
  include?: string;
  exclude?: string;
  useIgnoreFiles?: boolean;
  /** Each matching file as soon as it is reported. */
  onFileResult?: (result: ProjectSearchResult) => void;
  /** Running count of scanned files. */
  onProgress?: (scannedFiles: number) => void;
  /** Polled while the search runs; true cancels it. */
  isCancelled?: () => boolean;
}

export type NativeSearchOutcome =
  | {
      kind: "done";
      results: ProjectSearchResult[];
      scannedFiles: number;
      skippedLarge: number;
      skippedBinary: number;
      unreadableFiles: number;
      truncated: boolean;
      cancelled: boolean;
      elapsedMs: number;
    }
  /** The native engine cannot run this query (pattern syntax); use JavaScript. */
  | { kind: "unsupported"; reason: string };

export interface NativeSearchBridge {
  invoke: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  createChannel: <T>(onMessage: (message: T) => void) => unknown;
}

const defaultBridge: NativeSearchBridge = {
  invoke: (command, args) => invoke(command, args),
  createChannel: <T>(onMessage: (message: T) => void) => {
    const channel = new Channel<T>();
    channel.onmessage = onMessage;
    return channel;
  },
};

/** True inside the desktop app (the native engine is unavailable in tests and browsers). */
export function isNativeSearchAvailable(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let nextJobId = 1;

/** Ids shared by native searches and listings (one cancellation table). */
export function nextNativeJobId(): number {
  return nextJobId++;
}
const CANCEL_POLL_MS = 50;
/** How long to wait for result messages still in flight after the command returns. */
const DRAIN_TIMEOUT_MS = 2_000;

function errorKind(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "kind" in error
    ? String((error as { kind: unknown }).kind)
    : undefined;
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return error instanceof Error ? error.message : String(error);
}

export async function searchWorkspaceNative(
  root: string,
  query: SearchQuery,
  options: NativeSearchOptions = {},
  bridge: NativeSearchBridge = defaultBridge,
): Promise<NativeSearchOutcome> {
  let pattern = query.text;
  if (query.regexp) {
    const translated = jsRegexToNative(query.text);
    if (translated === null) {
      return { kind: "unsupported", reason: "Pattern uses syntax only the editor engine supports." };
    }
    pattern = translated;
  }
  const request: NativeSearchRequest = {
    root,
    pattern,
    isRegex: query.regexp,
    caseSensitive: query.caseSensitive,
    wholeWord: query.wholeWord,
    include: compileSearchGlobSources(options.include ?? ""),
    exclude: compileSearchGlobSources(options.exclude ?? ""),
    useIgnoreFiles: options.useIgnoreFiles ?? true,
    skipNames: [...CATALOG_SKIPPED_NAMES],
    skipDirNames: [...SKIPPED_DIRECTORY_NAMES],
    skipExtensions: [...NON_TEXT_EXTENSIONS],
    maxFileBytes: MAX_SEARCH_FILE_BYTES,
    maxMatches: MAX_SEARCH_TOTAL_MATCHES,
  };

  const searchId = nextNativeJobId();
  const results: ProjectSearchResult[] = [];
  let receivedMatches = 0;
  let caughtUp: (() => void) | null = null;
  let expectedMatches = Number.POSITIVE_INFINITY;
  const channel = bridge.createChannel<NativeSearchEvent>((event) => {
    if (event.kind === "files") {
      for (const raw of event.results) {
        const result = { path: normalizePathForStorage(raw.path), matches: raw.matches };
        results.push(result);
        receivedMatches += result.matches.length;
        options.onFileResult?.(result);
      }
      if (receivedMatches >= expectedMatches) {
        caughtUp?.();
      }
    } else if (event.kind === "progress") {
      options.onProgress?.(event.scanned);
    }
  });

  let cancelSent = false;
  const poll = setInterval(() => {
    if (!cancelSent && options.isCancelled?.()) {
      cancelSent = true;
      void bridge.invoke("workspace_search_cancel", { searchId }).catch(() => {});
    }
  }, CANCEL_POLL_MS);

  let summary: NativeSearchSummary;
  try {
    summary = await bridge.invoke<NativeSearchSummary>("workspace_search", {
      searchId,
      request,
      onEvent: channel,
    });
  } catch (error: unknown) {
    if (errorKind(error) === "invalidPattern") {
      return { kind: "unsupported", reason: errorMessage(error) };
    }
    throw new Error(errorMessage(error));
  } finally {
    clearInterval(poll);
  }

  // Channel messages and the command's reply travel separately: wait for any
  // results still in flight before reporting the search as finished.
  if (receivedMatches < summary.totalMatches) {
    expectedMatches = summary.totalMatches;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, DRAIN_TIMEOUT_MS);
      caughtUp = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  results.sort(compareSearchResultPaths);
  return {
    kind: "done",
    results,
    scannedFiles: summary.scannedFiles,
    skippedLarge: summary.skippedLarge,
    skippedBinary: summary.skippedBinary,
    unreadableFiles: summary.unreadableFiles,
    truncated: summary.truncated,
    cancelled: summary.cancelled || cancelSent,
    elapsedMs: summary.elapsedMs,
  };
}
