import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCommandId } from "../domain/contracts";
import { MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import {
  resetCommandBindingOverrides,
  setCommandBindingOverrides,
} from "../commands/commandBindingRuntime";
import { mockNavigatorPlatform } from "../test/helpers";

vi.mock("@tauri-apps/api/menu", () => {
  const submenu = {
    items: vi.fn().mockResolvedValue([]),
    removeAt: vi.fn().mockResolvedValue(undefined),
    append: vi.fn().mockResolvedValue(undefined),
    setAsWindowsMenuForNSApp: vi.fn().mockResolvedValue(undefined),
  };
  return {
    Menu: {
      new: vi.fn().mockResolvedValue({
        setAsAppMenu: vi.fn().mockResolvedValue(undefined),
      }),
    },
    MenuItem: {
      new: vi.fn(async (options: Record<string, unknown>) => ({
        options,
        setAccelerator: vi.fn().mockResolvedValue(undefined),
      })),
    },
    PredefinedMenuItem: {
      new: vi.fn(async (options: Record<string, unknown>) => ({ predefined: options })),
    },
    Submenu: {
      new: vi.fn(async (options: Record<string, unknown>) => ({ ...submenu, options })),
    },
  };
});

vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn().mockResolvedValue("/home/user"),
}));

vi.mock("./logging", () => ({
  logDiagnostic: vi.fn().mockResolvedValue(undefined),
}));

import {
  initializeAppMenu,
  queueOpenRecentPath,
  resetAppMenuForTests,
  shouldInitializeAppMenu,
  takeQueuedOpenRecentPath,
} from "./appMenu";

describe("open recent path queue", () => {
  beforeEach(() => {
    resetAppMenuForTests();
  });

  afterEach(() => {
    resetAppMenuForTests();
  });

  it("returns null when the queue is empty", () => {
    expect(takeQueuedOpenRecentPath()).toBeNull();
  });

  it("round-trips a queued path through takeQueuedOpenRecentPath", async () => {
    const runCommand = vi.fn<(commandId: AppCommandId) => void>();
    await initializeAppMenu(runCommand, []);

    queueOpenRecentPath("/tmp/recent.txt");

    expect(runCommand).toHaveBeenCalledWith("file.openRecent");
    expect(takeQueuedOpenRecentPath()).toBe("/tmp/recent.txt");
    expect(takeQueuedOpenRecentPath()).toBeNull();
  });

  it("ignores queueOpenRecentPath when menuRunCommand is not registered", () => {
    queueOpenRecentPath("/tmp/orphan.txt");
    expect(takeQueuedOpenRecentPath()).toBeNull();
  });
});

describe("shouldInitializeAppMenu", () => {
  it("returns true only for the main window label", () => {
    expect(shouldInitializeAppMenu("main")).toBe(true);
    expect(shouldInitializeAppMenu("secondary")).toBe(false);
    expect(shouldInitializeAppMenu("win-2")).toBe(false);
  });
});

interface MockMenuItem {
  options: { id: string; accelerator?: string };
  setAccelerator: ReturnType<typeof vi.fn>;
}

async function resolvedMenuItem(id: string): Promise<MockMenuItem> {
  const calls = vi.mocked(MenuItem.new).mock.calls;
  const results = vi.mocked(MenuItem.new).mock.results;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    if ((calls[index][0] as MockMenuItem["options"]).id === id) {
      return (await results[index].value) as MockMenuItem;
    }
  }
  throw new Error(`No menu item ${id}`);
}

function predefinedItems(): string[] {
  return vi
    .mocked(PredefinedMenuItem.new)
    .mock.calls.map((call) => (call[0] as { item: unknown }).item)
    .filter((item): item is string => typeof item === "string" && item !== "Separator");
}

function submenuTitles(): string[] {
  return vi.mocked(Submenu.new).mock.calls.map((call) => (call[0] as { text: string }).text);
}

describe("menu shortcuts follow command bindings", () => {
  let restorePlatform: () => void = () => {};

  beforeEach(() => {
    resetAppMenuForTests();
    resetCommandBindingOverrides();
    vi.mocked(MenuItem.new).mockClear();
    vi.mocked(PredefinedMenuItem.new).mockClear();
    vi.mocked(Submenu.new).mockClear();
    restorePlatform = mockNavigatorPlatform("MacIntel");
  });

  afterEach(() => {
    resetAppMenuForTests();
    resetCommandBindingOverrides();
    restorePlatform();
  });

  it("builds accelerators from the current platform's bindings", async () => {
    await initializeAppMenu(vi.fn(), []);
    expect((await resolvedMenuItem("cmd.file.save")).options.accelerator).toBe("Cmd+S");
    expect((await resolvedMenuItem("cmd.edit.redo")).options.accelerator).toBe("Cmd+Shift+Z");
    expect((await resolvedMenuItem("cmd.edit.findNext")).options.accelerator).toBe("Cmd+G");
    expect((await resolvedMenuItem("cmd.edit.duplicateLine")).options.accelerator).toBe(
      "Shift+Alt+Down",
    );
    expect((await resolvedMenuItem("cmd.edit.triggerCompletion")).options.accelerator).toBe(
      "Alt+Escape",
    );
    expect((await resolvedMenuItem("cmd.app.quit")).options.accelerator).toBe("CmdOrCtrl+Q");
    expect((await resolvedMenuItem("cmd.file.rename")).options.accelerator).toBeUndefined();
  });

  it("uses the Windows bindings on Windows", async () => {
    restorePlatform();
    restorePlatform = mockNavigatorPlatform("Win32");
    await initializeAppMenu(vi.fn(), []);
    expect((await resolvedMenuItem("cmd.edit.redo")).options.accelerator).toBe("Ctrl+Y");
    expect((await resolvedMenuItem("cmd.edit.findNext")).options.accelerator).toBe("F3");
    expect((await resolvedMenuItem("cmd.edit.fold")).options.accelerator).toBe("Ctrl+Shift+[");
  });

  it("updates accelerators when a command is rebound or reset", async () => {
    await initializeAppMenu(vi.fn(), []);
    const save = await resolvedMenuItem("cmd.file.save");
    const quit = await resolvedMenuItem("cmd.app.quit");

    setCommandBindingOverrides({ "file.save": { mac: "Cmd+Alt+K" } });
    await vi.waitFor(() => expect(save.setAccelerator).toHaveBeenLastCalledWith("Cmd+Alt+K"));

    setCommandBindingOverrides({});
    await vi.waitFor(() => expect(save.setAccelerator).toHaveBeenLastCalledWith("Cmd+S"));
    expect(quit.setAccelerator).not.toHaveBeenCalled();
  });

  it("stops following bindings after a reset", async () => {
    await initializeAppMenu(vi.fn(), []);
    const save = await resolvedMenuItem("cmd.file.save");
    resetAppMenuForTests();
    setCommandBindingOverrides({ "file.save": { mac: "Cmd+Alt+K" } });
    await Promise.resolve();
    expect(save.setAccelerator).not.toHaveBeenCalled();
  });

  it("adds the standard macOS app and Window menu items", async () => {
    await initializeAppMenu(vi.fn(), []);
    expect(submenuTitles()).toContain("Window");
    expect(predefinedItems()).toEqual(
      expect.arrayContaining([
        "Services",
        "Hide",
        "HideOthers",
        "ShowAll",
        "Minimize",
        "Maximize",
        "Fullscreen",
        "BringAllToFront",
      ]),
    );
    const windowMenu = (await vi.mocked(Submenu.new).mock.results[
      submenuTitles().indexOf("Window")
    ].value) as { setAsWindowsMenuForNSApp: ReturnType<typeof vi.fn> };
    expect(windowMenu.setAsWindowsMenuForNSApp).toHaveBeenCalled();
  });

  it("leaves the macOS-only items out on Windows", async () => {
    restorePlatform();
    restorePlatform = mockNavigatorPlatform("Win32");
    await initializeAppMenu(vi.fn(), []);
    expect(submenuTitles()).not.toContain("Window");
    expect(predefinedItems()).not.toContain("Hide");
    expect(predefinedItems()).not.toContain("Minimize");
  });
});
