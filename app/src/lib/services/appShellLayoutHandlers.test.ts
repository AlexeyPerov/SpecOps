import { describe, expect, it, vi } from "vitest";
import type { WorkspaceLayoutState } from "../domain/contracts";
import { defaultWorkspaceLayout } from "./panelLayout";

const layoutRef: { current: WorkspaceLayoutState } = { current: defaultWorkspaceLayout() };

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./consoleTabPrefs", () => ({ writeConsoleHeightPreference: vi.fn() }));
vi.mock("../state/appState", () => ({
  appState: {
    setProjectPanelCollapsed: vi.fn((collapsed: boolean) => {
      layoutRef.current = { ...layoutRef.current, projectPanelCollapsed: collapsed };
    }),
  },
}));

import { createAppShellLayoutHandlers } from "./appShellLayoutHandlers";

function createHarness(initialWidth: number) {
  layoutRef.current = defaultWorkspaceLayout();
  const state = {
    shellMainRowWidth: initialWidth,
    autoProjectPanelCollapsed: false,
  };
  const handlers = createAppShellLayoutHandlers({
    getShellMainRowEl: () => null,
    getEditorPaneEl: () => null,
    setShellMainRowWidth: () => {},
    setEditorPaneWidth: () => {},
    getShellMainRowWidth: () => state.shellMainRowWidth,
    getEditorPaneWidth: () => 0,
    getActiveWorkspaceRoot: () => "/tmp/workspace",
    getIsSessionTabActive: () => false,
    getWorkspaceLayout: () => layoutRef.current,
    getConsoleOpen: () => false,
    setConsoleOpen: () => {},
    getAutoProjectPanelCollapsed: () => state.autoProjectPanelCollapsed,
    setAutoProjectPanelCollapsed: (collapsed) => {
      state.autoProjectPanelCollapsed = collapsed;
    },
    getAutoSessionsSidebarCollapsed: () => false,
    setAutoSessionsSidebarCollapsed: () => {},
    getActiveDocument: () => undefined,
    getConsoleHeightPx: () => 0,
    setConsoleHeightPx: () => {},
    getLayoutResizeObserver: () => null,
    setLayoutResizeObserver: () => {},
  });
  const panelVisible = () =>
    !layoutRef.current.projectPanelCollapsed && !state.autoProjectPanelCollapsed;
  return { state, handlers, panelVisible };
}

describe("createAppShellLayoutHandlers project panel expand", () => {
  it("expands the project panel even while the window is below the collapse width", () => {
    const { handlers, panelVisible } = createHarness(1000);
    handlers.applyResponsiveLayoutRules();
    expect(panelVisible()).toBe(false);

    handlers.toggleProjectPanelCollapsed(false);
    handlers.applyResponsiveLayoutRules();
    expect(panelVisible()).toBe(true);
  });

  it("re-expands after a manual collapse in a narrow window", () => {
    const { handlers, panelVisible } = createHarness(1000);
    handlers.applyResponsiveLayoutRules();
    handlers.toggleProjectPanelCollapsed(false);
    handlers.applyResponsiveLayoutRules();

    handlers.toggleProjectPanelCollapsed(true);
    handlers.applyResponsiveLayoutRules();
    expect(panelVisible()).toBe(false);

    handlers.toggleProjectPanelCollapsed(false);
    handlers.applyResponsiveLayoutRules();
    expect(panelVisible()).toBe(true);
  });

  it("auto-collapses again on the next narrowing after the window was widened", () => {
    const { state, handlers, panelVisible } = createHarness(1000);
    handlers.applyResponsiveLayoutRules();
    handlers.toggleProjectPanelCollapsed(false);
    handlers.applyResponsiveLayoutRules();

    state.shellMainRowWidth = 1300;
    handlers.applyResponsiveLayoutRules();
    expect(panelVisible()).toBe(true);

    state.shellMainRowWidth = 1000;
    handlers.applyResponsiveLayoutRules();
    expect(panelVisible()).toBe(false);
  });
});
