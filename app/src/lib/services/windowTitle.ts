import { basename } from "../state/appState/documentHelpers";

export const APP_WINDOW_TITLE = "SpecOps";

/**
 * Native window title shown in the OS window list (macOS Dock / Window menu,
 * Mission Control, taskbar): "<active tab> — <workspace>", falling back to
 * whichever part exists, then to the app name.
 */
export function composeWindowTitle(input: {
  tabLabel: string | null | undefined;
  workspaceRoot: string | null | undefined;
}): string {
  const tabLabel = input.tabLabel?.trim() || "";
  const workspaceName = input.workspaceRoot ? basename(input.workspaceRoot).trim() : "";
  if (tabLabel && workspaceName && tabLabel !== workspaceName) {
    return `${tabLabel} — ${workspaceName}`;
  }
  return tabLabel || workspaceName || APP_WINDOW_TITLE;
}

/** Push titles to the native window, skipping repeats and swallowing failures. */
export function createWindowTitleSync(setTitle: (title: string) => Promise<void>) {
  let lastTitle: string | null = null;
  return (title: string) => {
    if (title === lastTitle) return;
    lastTitle = title;
    void Promise.resolve()
      .then(() => setTitle(title))
      .catch(() => {
        if (lastTitle === title) lastTitle = null;
      });
  };
}
