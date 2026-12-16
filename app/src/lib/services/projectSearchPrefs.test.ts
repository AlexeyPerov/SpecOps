import { beforeEach, describe, expect, it, vi } from "vitest";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { atomicWriteTextFile } from "./atomicWrite";
import {
  DEFAULT_PROJECT_SEARCH_LAYOUT,
  normalizeProjectSearchWidthPx,
  parseProjectSearchLayout,
  readProjectSearchLayout,
  writeProjectSearchLayout,
} from "./projectSearchPrefs";

vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: vi.fn() }));
vi.mock("./atomicWrite", () => ({ atomicWriteTextFile: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./appDataDir", () => ({ ensureSpecOpsDataDir: vi.fn().mockResolvedValue("/data") }));
vi.mock("@tauri-apps/api/path", () => ({ join: (...parts: string[]) => parts.join("/") }));

const readTextFileMock = vi.mocked(readTextFile);
const writeMock = vi.mocked(atomicWriteTextFile);

describe("project search layout prefs", () => {
  beforeEach(() => {
    readTextFileMock.mockReset();
    writeMock.mockClear();
  });

  it("clamps widths and falls back field by field", () => {
    expect(normalizeProjectSearchWidthPx(100, 1400)).toBe(280);
    expect(normalizeProjectSearchWidthPx(2000, 1400)).toBe(700);
    expect(normalizeProjectSearchWidthPx("x", 1400)).toBe(380);
    expect(parseProjectSearchLayout({ dock: "nowhere", heightPx: "tall" })).toEqual(
      expect.objectContaining({ dock: "bottom", heightPx: DEFAULT_PROJECT_SEARCH_LAYOUT.heightPx }),
    );
  });

  it("reads a saved layout and defaults when missing or from another version", async () => {
    readTextFileMock.mockResolvedValueOnce(JSON.stringify({ version: 1, dock: "side", heightPx: 260, widthPx: 420 }));
    await expect(readProjectSearchLayout()).resolves.toEqual({ dock: "side", heightPx: 260, widthPx: 420 });
    readTextFileMock.mockRejectedValueOnce(new Error("missing"));
    await expect(readProjectSearchLayout()).resolves.toEqual(DEFAULT_PROJECT_SEARCH_LAYOUT);
    readTextFileMock.mockResolvedValueOnce(JSON.stringify({ version: 9, dock: "side" }));
    await expect(readProjectSearchLayout()).resolves.toEqual(DEFAULT_PROJECT_SEARCH_LAYOUT);
  });

  it("writes a versioned snapshot", async () => {
    await writeProjectSearchLayout({ dock: "side", heightPx: 300, widthPx: 400 });
    const [path, json] = writeMock.mock.calls[0]!;
    expect(path).toBe("/data/project-search-prefs.json");
    expect(JSON.parse(json as string)).toMatchObject({ version: 1, dock: "side", heightPx: 300, widthPx: 400 });
  });
});
