/**
 * Build the Quick Open / Find in Project file catalog with one native walk
 * (the backend's parallel, `.gitignore`-aware walker) instead of one
 * directory-listing round trip per folder.
 *
 * Applies the catalog policy of {@link enumerateCatalogWorkspaceFiles}: dot
 * files included except the skipped names, heavy folders, binary formats
 * without a preview, ignore files, the entry cap. The ignore files met on the
 * way come back as rule sets, so files created later (watcher events) are
 * checked against the same rules.
 */
import { invoke } from "@tauri-apps/api/core";
import { normalizePathForStorage } from "./diskFingerprint";
import { CATALOG_EXCLUDED_EXTENSIONS } from "./fileContentKind";
import { parseIgnoreFile, type IgnoreRuleSet } from "./ignorePatterns";
import { nextNativeJobId } from "./nativeWorkspaceSearch";
import {
  CATALOG_SKIPPED_NAMES,
  MAX_TRAVERSAL_ENTRIES,
  SKIPPED_DIRECTORY_NAMES,
  type EnumerateOpenableFilesResult,
} from "./workspaceTraversal";

interface NativeIgnoreFile {
  base: string;
  name: string;
  content: string;
}

interface NativeListResult {
  paths: string[];
  partialErrors: string[];
  ignoreFiles: NativeIgnoreFile[];
  truncated: boolean;
  cancelled: boolean;
  elapsedMs: number;
}

export interface NativeListingOptions {
  isCancelled?: () => boolean;
  /** Default true. */
  respectIgnoreFiles?: boolean;
}

export type NativeInvoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>;

const CANCEL_POLL_MS = 50;
/** Precedence inside one folder, lowest first (as in the JavaScript walk). */
const IGNORE_FILE_ORDER = ["exclude", ".gitignore", ".ignore"];

/** Group ignore files by folder into rule sets, outermost folders first. */
export function ignoreRuleSetsFromFiles(files: readonly NativeIgnoreFile[]): IgnoreRuleSet[] {
  const byBase = new Map<string, NativeIgnoreFile[]>();
  for (const file of files) {
    const list = byBase.get(file.base) ?? [];
    list.push(file);
    byBase.set(file.base, list);
  }
  const sets: IgnoreRuleSet[] = [];
  for (const [base, list] of byBase) {
    list.sort((a, b) => IGNORE_FILE_ORDER.indexOf(a.name) - IGNORE_FILE_ORDER.indexOf(b.name));
    const rules = list.flatMap((file) => parseIgnoreFile(file.content));
    if (rules.length > 0) {
      sets.push({ base, rules });
    }
  }
  const depth = (base: string) => (base ? base.split("/").length : 0);
  return sets.sort((a, b) => depth(a.base) - depth(b.base));
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return error instanceof Error ? error.message : String(error);
}

export async function listWorkspaceFilesNative(
  rootPath: string,
  options: NativeListingOptions = {},
  call: NativeInvoke = (command, args) => invoke(command, args),
): Promise<EnumerateOpenableFilesResult> {
  const respectIgnoreFiles = options.respectIgnoreFiles ?? true;
  const jobId = nextNativeJobId();
  let cancelSent = false;
  const poll = setInterval(() => {
    if (!cancelSent && options.isCancelled?.()) {
      cancelSent = true;
      void call("workspace_search_cancel", { searchId: jobId }).catch(() => {});
    }
  }, CANCEL_POLL_MS);
  let result: NativeListResult;
  try {
    result = await call<NativeListResult>("workspace_list_files", {
      jobId,
      request: {
        root: rootPath,
        useIgnoreFiles: respectIgnoreFiles,
        skipNames: [...CATALOG_SKIPPED_NAMES],
        skipDirNames: [...SKIPPED_DIRECTORY_NAMES],
        skipExtensions: [...CATALOG_EXCLUDED_EXTENSIONS],
        maxEntries: MAX_TRAVERSAL_ENTRIES,
      },
    });
  } catch (error: unknown) {
    throw new Error(errorMessage(error));
  } finally {
    clearInterval(poll);
  }
  const partialErrors = result.partialErrors.map(normalizePathForStorage);
  if (result.cancelled || options.isCancelled?.()) {
    return { paths: [], partialErrors, cancelled: true };
  }
  const paths = result.paths.map(normalizePathForStorage);
  paths.sort((a, b) => a.localeCompare(b));
  return {
    paths,
    partialErrors,
    cancelled: false,
    truncated: result.truncated,
    ...(respectIgnoreFiles ? { ignoreRuleSets: ignoreRuleSetsFromFiles(result.ignoreFiles) } : {}),
  };
}
