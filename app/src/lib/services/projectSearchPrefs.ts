/**
 * Find in Project panel layout, kept between launches: where it is docked
 * (bottom, under the editor, or side, in a column beside it) and its size in
 * each place. Stored in the app data folder; missing or unreadable prefs fall
 * back to the defaults.
 */
import { join } from "@tauri-apps/api/path";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { atomicWriteTextFile } from "./atomicWrite";
import { ensureSpecOpsDataDir } from "./appDataDir";
import { DEFAULT_CONSOLE_HEIGHT_PX, normalizeConsoleHeightPx } from "./consoleTabPrefs";

export type ProjectSearchDock = "bottom" | "side";

export interface ProjectSearchLayout {
  dock: ProjectSearchDock;
  /** Height when docked at the bottom. */
  heightPx: number;
  /** Width when docked at the side. */
  widthPx: number;
}

export const DEFAULT_PROJECT_SEARCH_WIDTH_PX = 380;
export const MIN_PROJECT_SEARCH_WIDTH_PX = 280;

export const DEFAULT_PROJECT_SEARCH_LAYOUT: ProjectSearchLayout = {
  dock: "bottom",
  heightPx: DEFAULT_CONSOLE_HEIGHT_PX,
  widthPx: DEFAULT_PROJECT_SEARCH_WIDTH_PX,
};

const FILE_NAME = "project-search-prefs.json";

/** Clamp the side width to [minimum, half the window]. */
export function normalizeProjectSearchWidthPx(
  value: unknown,
  viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280,
): number {
  const max = Math.max(MIN_PROJECT_SEARCH_WIDTH_PX, Math.floor(viewportWidth * 0.5));
  const parsed = typeof value === "number" && Number.isFinite(value)
    ? Math.floor(value)
    : DEFAULT_PROJECT_SEARCH_WIDTH_PX;
  return Math.max(MIN_PROJECT_SEARCH_WIDTH_PX, Math.min(max, parsed));
}

/** Validate a stored snapshot field by field. */
export function parseProjectSearchLayout(raw: unknown): ProjectSearchLayout {
  const value = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    dock: value.dock === "side" ? "side" : "bottom",
    heightPx: typeof value.heightPx === "number"
      ? normalizeConsoleHeightPx(value.heightPx)
      : DEFAULT_PROJECT_SEARCH_LAYOUT.heightPx,
    widthPx: normalizeProjectSearchWidthPx(value.widthPx),
  };
}

async function prefsPath(): Promise<string> {
  return join(await ensureSpecOpsDataDir(), FILE_NAME);
}

export async function readProjectSearchLayout(): Promise<ProjectSearchLayout> {
  try {
    const parsed = JSON.parse(await readTextFile(await prefsPath())) as { version?: unknown };
    if (parsed.version !== 1) {
      return { ...DEFAULT_PROJECT_SEARCH_LAYOUT };
    }
    return parseProjectSearchLayout(parsed);
  } catch {
    return { ...DEFAULT_PROJECT_SEARCH_LAYOUT };
  }
}

export async function writeProjectSearchLayout(layout: ProjectSearchLayout): Promise<void> {
  const snapshot = {
    version: 1,
    updatedAt: new Date().toISOString(),
    ...parseProjectSearchLayout(layout),
  };
  await atomicWriteTextFile(await prefsPath(), JSON.stringify(snapshot, null, 2));
}
