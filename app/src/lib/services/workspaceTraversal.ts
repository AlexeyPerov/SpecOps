/**
 * Shared workspace traversal policy for project tree, file catalog, and search.
 * Enumerates openable files without reading file contents.
 */

import { readDir, readTextFile, type DirEntry } from "@tauri-apps/plugin-fs";
import { isOpenableFilePath } from "../editor/editorLanguage";
import { isCatalogFilePath } from "./fileContentKind";
import {
  isIgnoredEntry,
  parseIgnoreFile,
  type IgnoreRule,
  type IgnoreRuleSet,
} from "./ignorePatterns";
import { normalizePathForStorage, normalizePathSync } from "./diskFingerprint";

export const SKIPPED_DIRECTORY_NAMES = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".venv",
  "__pycache__",
]);

/**
 * Names the file catalog (Quick Open, Find in Project) never lists, even
 * though it includes other dot files and folders: version-control internals,
 * IDE state and common tool caches. Projects describe the rest of their
 * generated output in `.gitignore`, which the catalog honours.
 */
export const CATALOG_SKIPPED_NAMES = new Set([
  ".git", ".svn", ".hg", ".jj", ".bzr",
  ".ds_store", "thumbs.db", ".trash",
  ".idea", ".vs",
  ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", ".cache", ".angular",
  ".gradle", ".dart_tool", ".pub-cache",
  ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox",
  ".terraform", ".yarn", ".npm", ".pnpm-store",
]);

/** True when the catalog skips this file or folder name outright. */
export function isCatalogSkippedName(name: string, isDirectory: boolean): boolean {
  const lower = name.toLowerCase();
  return CATALOG_SKIPPED_NAMES.has(lower) || (isDirectory && SKIPPED_DIRECTORY_NAMES.has(lower));
}

/** Ignore files read in every folder, in increasing precedence. */
export const IGNORE_FILE_NAMES = [".gitignore", ".ignore"] as const;

export type WorkspaceListEntry = Pick<DirEntry, "name" | "isDirectory" | "isFile"> & {
  isHidden?: boolean;
  isSymlink?: boolean;
};

function entryIsHidden(entry: WorkspaceListEntry): boolean {
  return entry.isHidden === true;
}

export function shouldSkipDirectoryEntry(entry: WorkspaceListEntry): boolean {
  if (!entry.isDirectory) {
    return false;
  }
  const name = entry.name;
  if (name.startsWith(".")) {
    return true;
  }
  if (entryIsHidden(entry)) {
    return true;
  }
  return SKIPPED_DIRECTORY_NAMES.has(name.toLowerCase());
}

export function shouldSkipFileEntry(entry: WorkspaceListEntry): boolean {
  if (entry.isDirectory) {
    return false;
  }
  const name = entry.name;
  if (name.startsWith(".")) {
    return true;
  }
  if (entryIsHidden(entry)) {
    return true;
  }
  return false;
}

/** Heavy dirs skipped even when the tree shows hidden files. */
export function shouldSkipHeavyDirectoryName(name: string): boolean {
  return SKIPPED_DIRECTORY_NAMES.has(name.toLowerCase());
}

export function joinDirectoryPath(directoryPath: string, name: string): string {
  const base = directoryPath.replace(/[\\/]+$/, "");
  return `${base}/${name}`;
}

/**
 * Slash-normalized workspace root with original casing preserved — used as the
 * traversal root and for display forms. Case-fold only when comparing paths
 * (see `normalizePathSync`).
 */
export function normalizeWorkspaceRoot(rootPath: string): string {
  return normalizePathForStorage(rootPath).replace(/[\\/]+$/, "");
}

export function relativePathFromRoot(absolutePath: string, workspaceRoot: string): string {
  const root = normalizeWorkspaceRoot(workspaceRoot);
  const path = normalizePathForStorage(absolutePath);
  const compareRoot = normalizePathSync(root);
  const comparePath = normalizePathSync(path);
  if (comparePath === compareRoot) {
    return "";
  }
  if (comparePath.startsWith(`${compareRoot}/`)) {
    // Slice the case-preserving form (same segment layout as the folded key)
    // so displayed relative paths keep the real on-disk casing.
    return path.slice(root.length + 1);
  }
  return path;
}

export interface EnumerateOpenableFilesOptions {
  /** Tree filters may include hidden entries, while heavy directories remain excluded. */
  showHidden?: boolean;
  acceptsPath?: (path: string) => boolean;
  /** Return true to abort; checked between directories. */
  isCancelled?: () => boolean;
  /** Skip symlink entries (default true — shared with project tree). */
  skipSymlinks?: boolean;
  /** Injectable directory listing (e.g. shared workspace directory cache). */
  readDir?: (path: string) => Promise<WorkspaceListEntry[]>;
  /**
   * Catalog policy: list dot files and folders too, except
   * {@link CATALOG_SKIPPED_NAMES} and the heavy folders. Overrides `showHidden`.
   */
  includeDotEntries?: boolean;
  /**
   * Skip files and folders matched by `.gitignore` / `.ignore` files (and the
   * root `.git/info/exclude`). Ignored folders are not descended.
   */
  respectIgnoreFiles?: boolean;
  /** Injectable text read for ignore files. */
  readTextFile?: (path: string) => Promise<string>;
}

export interface EnumerateOpenableFilesResult {
  paths: string[];
  /** Absolute paths of directories that could not be read (non-fatal). */
  partialErrors: string[];
  cancelled: boolean;
  /** True when the walk stopped early at a depth or entry-count cap. */
  truncated?: boolean;
  /**
   * Ignore rules found during the walk (outermost folders first), so later
   * single-path checks (watcher-created files) follow the same rules.
   */
  ignoreRuleSets?: IgnoreRuleSet[];
}

/**
 * Traversal safety caps (H27). A pathological tree (symlink cycles surviving
 * the skip rules, or a root accidentally pointed at `$HOME`) should degrade to
 * a partial catalog, not an unbounded walk.
 */
const MAX_TRAVERSAL_DEPTH = 64;
export const MAX_TRAVERSAL_ENTRIES = 100_000;
/** Directory listings in flight at once during enumeration. */
const TRAVERSAL_CONCURRENCY = 8;

type PendingDirectory = {
  path: string;
  /** Workspace-relative path ("" for the root). */
  rel: string;
  depth: number;
  /** Ignore rules inherited from parent folders. */
  ruleSets: readonly IgnoreRuleSet[];
};

/**
 * Recursively enumerate matching file paths under a workspace root.
 * Does not read file contents. Unreadable directories are skipped and recorded.
 */
export async function enumerateWorkspaceFiles(
  rootPath: string,
  options: EnumerateOpenableFilesOptions = {},
): Promise<EnumerateOpenableFilesResult> {
  const skipSymlinks = options.skipSymlinks !== false;
  const root = normalizeWorkspaceRoot(rootPath);
  const paths: string[] = [];
  const partialErrors: string[] = [];
  let truncated = false;
  let visitedEntries = 0;
  const readDirFn =
    options.readDir ??
    (async (directoryPath: string) => {
      const entries = await readDir(directoryPath);
      return entries as WorkspaceListEntry[];
    });
  const readTextFileFn = options.readTextFile ?? ((path: string) => readTextFile(path));
  const respectIgnoreFiles = options.respectIgnoreFiles === true;
  const collectedRuleSets: IgnoreRuleSet[] = [];

  /** Rules of this folder's ignore files (and `.git/info/exclude` at the root). */
  async function loadIgnoreRules(
    directoryPath: string,
    rel: string,
    entries: readonly WorkspaceListEntry[],
  ): Promise<IgnoreRuleSet | null> {
    const sources: string[] = [];
    if (rel === "" && entries.some((entry) => entry.isDirectory && entry.name === ".git")) {
      sources.push(joinDirectoryPath(joinDirectoryPath(joinDirectoryPath(directoryPath, ".git"), "info"), "exclude"));
    }
    for (const name of IGNORE_FILE_NAMES) {
      if (entries.some((entry) => entry.isFile && entry.name === name)) {
        sources.push(joinDirectoryPath(directoryPath, name));
      }
    }
    const rules: IgnoreRule[] = [];
    for (const source of sources) {
      try {
        rules.push(...parseIgnoreFile(await readTextFileFn(source)));
      } catch {
        // Unreadable ignore file: nothing to apply.
      }
    }
    return rules.length > 0 ? { base: rel, rules } : null;
  }

  // Paths are joined synchronously: `@tauri-apps/api/path.join` is one IPC
  // round-trip per call, which made enumeration cost one hop per directory
  // entry on large trees (H27). `directoryPath` descends from a normalized
  // root, so plain string concatenation is equivalent.
  async function visit(current: PendingDirectory, pending: PendingDirectory[]): Promise<void> {
    const { path: directoryPath, depth, rel } = current;
    let entries: WorkspaceListEntry[];
    try {
      entries = await readDirFn(directoryPath);
    } catch {
      partialErrors.push(directoryPath);
      return;
    }
    let ruleSets = current.ruleSets;
    if (respectIgnoreFiles) {
      const own = await loadIgnoreRules(directoryPath, rel, entries);
      if (own) {
        ruleSets = [...ruleSets, own];
        collectedRuleSets.push(own);
      }
    }

    for (const raw of entries) {
      if (options.isCancelled?.()) {
        return;
      }
      if (visitedEntries >= MAX_TRAVERSAL_ENTRIES) {
        truncated = true;
        return;
      }
      visitedEntries += 1;
      // A single very wide directory must not monopolize the WebView thread.
      if (visitedEntries % 2048 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const entry = raw as WorkspaceListEntry;
      if (skipSymlinks && entry.isSymlink) {
        continue;
      }
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory) {
        const skip = options.includeDotEntries
          ? entryIsHidden(entry) || isCatalogSkippedName(entry.name, true)
          : options.showHidden
            ? entryIsHidden(entry) || shouldSkipHeavyDirectoryName(entry.name)
            : shouldSkipDirectoryEntry(entry);
        if (skip || (respectIgnoreFiles && isIgnoredEntry(ruleSets, childRel, true))) {
          continue;
        }
        if (depth >= MAX_TRAVERSAL_DEPTH) {
          truncated = true;
          continue;
        }
        pending.push({
          path: joinDirectoryPath(directoryPath, entry.name),
          rel: childRel,
          depth: depth + 1,
          ruleSets,
        });
        continue;
      }
      const skipFile = options.includeDotEntries
        ? entryIsHidden(entry) || isCatalogSkippedName(entry.name, false)
        : options.showHidden
          ? entryIsHidden(entry)
          : shouldSkipFileEntry(entry);
      if (skipFile) {
        continue;
      }
      if (!entry.isFile) continue;
      if (respectIgnoreFiles && isIgnoredEntry(ruleSets, childRel, false)) {
        continue;
      }
      const path = joinDirectoryPath(directoryPath, entry.name);
      if ((options.acceptsPath ?? isOpenableFilePath)(path)) {
        paths.push(path);
      }
    }
  }

  // Each listing is one IPC round trip, so keep a few in flight instead of
  // walking strictly one directory at a time. Output order does not matter:
  // paths are sorted below.
  const pending: PendingDirectory[] = [{ path: root, rel: "", depth: 0, ruleSets: [] }];
  await new Promise<void>((resolve) => {
    let active = 0;
    const pump = (): void => {
      const stopped =
        options.isCancelled?.() === true || visitedEntries >= MAX_TRAVERSAL_ENTRIES;
      while (!stopped && active < TRAVERSAL_CONCURRENCY && pending.length > 0) {
        const next = pending.pop()!;
        active += 1;
        void visit(next, pending).finally(() => {
          active -= 1;
          pump();
        });
      }
      if (active === 0 && (stopped || pending.length === 0)) {
        if (visitedEntries >= MAX_TRAVERSAL_ENTRIES && pending.length > 0) {
          truncated = true;
        }
        resolve();
      }
    };
    pump();
  });

  if (options.isCancelled?.()) {
    return { paths: [], partialErrors, cancelled: true };
  }
  paths.sort((a, b) => a.localeCompare(b));
  // Outermost folders first, matching how rules are applied during the walk.
  collectedRuleSets.sort((a, b) => depthOf(a.base) - depthOf(b.base));
  return {
    paths,
    partialErrors,
    cancelled: false,
    truncated,
    ...(respectIgnoreFiles ? { ignoreRuleSets: collectedRuleSets } : {}),
  };
}

function depthOf(rel: string): number {
  return rel ? rel.split("/").length : 0;
}

/** Open-all-in-folder keeps the known-language allow-list. */
export function enumerateOpenableWorkspaceFiles(
  rootPath: string, options: EnumerateOpenableFilesOptions = {},
): Promise<EnumerateOpenableFilesResult> {
  return enumerateWorkspaceFiles(rootPath, { ...options, acceptsPath: isOpenableFilePath });
}

/**
 * Quick Open / Find in Project catalog: every file the app can open, not just
 * the languages it highlights (the allow-list used before hid `.java`, `.kt`,
 * `.swift`, `.c`/`.h`, `.scss`, `.vue`, `.ini`, `.csproj`, …). Dot files and
 * folders such as `.github` are included; `.gitignore` / `.ignore` rules are
 * honoured unless `respectIgnoreFiles` is false.
 */
export function enumerateCatalogWorkspaceFiles(
  rootPath: string, options: EnumerateOpenableFilesOptions = {},
): Promise<EnumerateOpenableFilesResult> {
  return enumerateWorkspaceFiles(rootPath, {
    ...options,
    acceptsPath: isCatalogFilePath,
    includeDotEntries: true,
    respectIgnoreFiles: options.respectIgnoreFiles ?? true,
  });
}
