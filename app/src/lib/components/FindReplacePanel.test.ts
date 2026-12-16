import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import FindReplacePanel from "./FindReplacePanel.svelte";
import FindReplacePanelHarness from "./FindReplacePanel.harness.svelte";
import { mountComponent } from "./_testComponentMount";
import type { EditorCommandRunner } from "../types/editor";

function fakeRunner() {
  return {
    setSearchQuery: vi.fn(),
    findNext: vi.fn(() => true),
    findPrevious: vi.fn(() => true),
    replaceAndFindNext: vi.fn(() => true),
    replaceAll: vi.fn(() => 2),
    getMatchInfo: vi.fn(() => ({ total: 3, current: 1 })),
  };
}

/** A runner with find in selection: the scope follows `setSearchScope`. */
function scopedRunner(selection: { canScope: boolean; selectionSpansLines: boolean }) {
  const scope = { active: false };
  const runner = {
    ...fakeRunner(),
    setSearchScope: vi.fn((fromSelection: boolean) => {
      scope.active = fromSelection && selection.canScope;
      return scope.active;
    }),
    getSearchScopeInfo: vi.fn(() => ({ active: scope.active, ...selection })),
  };
  return { runner, scope };
}

function mountPanel(props: Record<string, unknown>, runner: ReturnType<typeof fakeRunner> = fakeRunner()) {
  const mounted = mountComponent(FindReplacePanel, {
    getEditorRunner: () => runner as unknown as EditorCommandRunner,
    ...props,
  });
  const input = mounted.host.querySelector<HTMLInputElement>("input[aria-label='Find']")!;
  const press = (init: KeyboardEventInit, target: HTMLElement = input) => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  };
  return { ...mounted, runner, input, press };
}

describe("FindReplacePanel", () => {
  it("re-seeds a stale query from the current selection on open", async () => {
    const { runner, input } = mountPanel({ findQuery: "alpha", getSelectionSeed: () => "beta" });
    await tick();
    expect(input.value).toBe("beta");
    // Type-ahead search keeps the selected occurrence as the current match.
    expect(runner.findNext).toHaveBeenCalledWith(
      expect.objectContaining({ text: "beta" }),
      { includeCurrent: true },
    );
    expect(document.activeElement).toBe(input);
  });

  it("escapes the seeded selection in regex mode", async () => {
    const { input } = mountPanel({ findRegexp: true, getSelectionSeed: () => "a.b(c)" });
    await tick();
    expect(input.value).toBe("a\\.b\\(c\\)");
  });

  it("keeps the panel open on Cmd/Ctrl+F and re-selects the query", async () => {
    const onClose = vi.fn();
    const { input, press } = mountPanel({ findQuery: "foo", onClose });
    await tick();
    input.setSelectionRange(3, 3);
    press({ key: "f", metaKey: true });
    press({ key: "f", ctrlKey: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(3);
    press({ key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("searches for whitespace-only queries", async () => {
    const { runner, press } = mountPanel({ findQuery: "  " });
    await tick();
    runner.findNext.mockClear();
    press({ key: "Enter" });
    expect(runner.findNext).toHaveBeenCalledWith(expect.objectContaining({ text: "  " }));
  });

  it("toggles options with Alt+C / Alt+W / Alt+R (by key code)", async () => {
    const { host, press } = mountPanel({ findQuery: "foo" });
    await tick();
    press({ key: "ç", code: "KeyC", altKey: true, metaKey: true });
    press({ key: "∑", code: "KeyW", altKey: true });
    press({ key: "®", code: "KeyR", altKey: true });
    await tick();
    const pressed = [...host.querySelectorAll("button[aria-pressed='true']")].map((button) => button.textContent?.trim());
    expect(pressed).toEqual(["Aa", "W", ".*"]);
  });

  it("handles focus / next / previous requests once each while open", async () => {
    const runner = fakeRunner();
    let request: (kind: "focus" | "next" | "previous") => void = () => {};
    let seed = "";
    const { host } = mountComponent(FindReplacePanelHarness, {
      runner: runner as unknown as EditorCommandRunner,
      getSelectionSeed: () => seed,
      expose: (fn: typeof request) => { request = fn; },
    });
    await tick();
    runner.findNext.mockClear();
    request("next");
    await tick();
    expect(runner.findNext).toHaveBeenCalledTimes(1);
    request("previous");
    await tick();
    expect(runner.findPrevious).toHaveBeenCalledTimes(1);
    // Cmd+F again with a new selection replaces the query and searches it.
    seed = "bar";
    request("focus");
    await tick();
    const input = host.querySelector<HTMLInputElement>("input[aria-label='Find']")!;
    expect(input.value).toBe("bar");
    expect(document.activeElement).toBe(input);
    expect(runner.findNext).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "bar" }),
      { includeCurrent: true },
    );
  });

  it("replaces all with Cmd/Ctrl+Enter in the replace field", async () => {
    const { host, runner, press } = mountPanel({ findQuery: "foo", replaceValue: "bar" });
    await tick();
    const replace = host.querySelector<HTMLInputElement>("input[aria-label='Replace']")!;
    replace.focus();
    press({ key: "Enter", metaKey: true }, replace);
    expect(runner.replaceAll).toHaveBeenCalledWith(expect.objectContaining({ text: "foo", replacement: "bar" }));
    press({ key: "Enter" }, replace);
    expect(runner.replaceAndFindNext).toHaveBeenCalledTimes(1);
  });

  it("hides replace when searching a read-only preview", async () => {
    const { host, press, runner } = mountPanel({ findQuery: "foo", replaceValue: "bar", readOnly: true });
    await tick();
    expect(host.querySelector("input[aria-label='Replace']")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("input[aria-label='Find']")!.placeholder).toBe("Find in preview");
    press({ key: "Enter", metaKey: true });
    expect(runner.replaceAll).not.toHaveBeenCalled();
  });

  it("recounts matches when the searched text changes", async () => {
    vi.useFakeTimers();
    try {
      let notify: () => void = () => {};
      const subscribeTargetChanges = vi.fn((listener: () => void) => {
        notify = listener;
        return () => {};
      });
      const { host, runner } = mountPanel({ findQuery: "foo", subscribeTargetChanges });
      await vi.advanceTimersByTimeAsync(0);
      expect(host.querySelector(".fr-counter")?.textContent).toBe("1 of 3");
      runner.getMatchInfo.mockReturnValue({ total: 5, current: 0 });
      notify();
      notify();
      await vi.advanceTimersByTimeAsync(250);
      expect(host.querySelector(".fr-counter")?.textContent).toBe("5 found");
    } finally {
      vi.useRealTimers();
    }
  });

  describe("select all matches (Alt+Enter)", () => {
    function mountWithSelect(selected: number, total: number, props: Record<string, unknown> = {}) {
      const notify = vi.fn();
      const runner = { ...fakeRunner(), selectAllMatches: vi.fn(() => selected) };
      runner.getMatchInfo.mockReturnValue({ total, current: 1 });
      const mounted = mountPanel({ findQuery: "foo", notify, ...props }, runner);
      return { ...mounted, notify, runner };
    }

    it("selects every match from the find or replace field", async () => {
      const { host, runner, notify, press } = mountWithSelect(3, 3);
      await tick();
      runner.findNext.mockClear();
      press({ key: "Enter", altKey: true });
      expect(runner.selectAllMatches).toHaveBeenCalledWith(expect.objectContaining({ text: "foo" }));
      expect(runner.findNext).not.toHaveBeenCalled();
      expect(notify).toHaveBeenLastCalledWith("Selected 3 matches.");
      const replace = host.querySelector<HTMLInputElement>("input[aria-label='Replace']")!;
      press({ key: "Enter", altKey: true }, replace);
      expect(runner.selectAllMatches).toHaveBeenCalledTimes(2);
      expect(runner.replaceAndFindNext).not.toHaveBeenCalled();
    });

    it("says when only the first matches were selected, or none", async () => {
      const capped = mountWithSelect(10_000, 12_345);
      await tick();
      capped.press({ key: "Enter", altKey: true });
      expect(capped.notify).toHaveBeenLastCalledWith("Selected the first 10000 of 12345 matches.");
      const none = mountWithSelect(0, 0);
      await tick();
      none.press({ key: "Enter", altKey: true });
      expect(none.notify).toHaveBeenLastCalledWith("No matches to select.");
    });

    it("is not offered in a read-only preview", async () => {
      const { runner, notify, press } = mountWithSelect(3, 3, { readOnly: true });
      await tick();
      press({ key: "Enter", altKey: true });
      expect(runner.selectAllMatches).not.toHaveBeenCalled();
      expect(notify).toHaveBeenLastCalledWith("Selecting every match works in the editor, not in the preview.");
    });
  });

  describe("find in selection", () => {
    const toggle = (host: HTMLElement) =>
      host.querySelector<HTMLButtonElement>("button[data-find-in-selection]")!;

    it("limits find to the selection with the toggle and lifts it again", async () => {
      const { runner } = scopedRunner({ canScope: true, selectionSpansLines: false });
      const { host, input, press } = mountPanel({ findQuery: "foo" }, runner);
      await tick();
      expect(runner.setSearchScope).toHaveBeenLastCalledWith(false);
      expect(toggle(host).getAttribute("aria-pressed")).toBe("false");

      runner.findNext.mockClear();
      toggle(host).click();
      await tick();
      expect(runner.setSearchScope).toHaveBeenLastCalledWith(true);
      expect(toggle(host).getAttribute("aria-pressed")).toBe("true");
      expect(input.placeholder).toBe("Find in selection");
      expect(runner.setSearchQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: "foo", inSelection: true }),
      );
      // Turning it on highlights and counts; it does not move the selection.
      expect(runner.findNext).not.toHaveBeenCalled();
      press({ key: "Enter" });
      expect(runner.findNext).toHaveBeenLastCalledWith(expect.objectContaining({ inSelection: true }));

      toggle(host).click();
      await tick();
      expect(runner.setSearchScope).toHaveBeenLastCalledWith(false);
      expect(runner.setSearchQuery.mock.lastCall?.[0].inSelection).toBeFalsy();
    });

    it("toggles with Alt+L and says to select text first when nothing is selected", async () => {
      const notify = vi.fn();
      const { runner } = scopedRunner({ canScope: false, selectionSpansLines: false });
      const { host, press } = mountPanel({ findQuery: "foo", notify }, runner);
      await tick();
      press({ key: "¬", code: "KeyL", altKey: true, metaKey: true });
      await tick();
      expect(notify).toHaveBeenCalledWith("Select the text to search in first.");
      expect(toggle(host).getAttribute("aria-pressed")).toBe("false");
    });

    it("opens limited to a multi-line selection and drops the scope on close", async () => {
      const { runner } = scopedRunner({ canScope: true, selectionSpansLines: true });
      const { host, unmount } = mountPanel({ findQuery: "foo" }, runner);
      await tick();
      expect(runner.setSearchScope).toHaveBeenCalledWith(true);
      expect(toggle(host).getAttribute("aria-pressed")).toBe("true");
      expect(runner.findNext).toHaveBeenCalledWith(
        expect.objectContaining({ inSelection: true }),
        { includeCurrent: true },
      );
      unmount();
      expect(runner.setSearchScope).toHaveBeenLastCalledWith(false);
    });

    it("turns off when the scope's text is gone and when another document is searched", async () => {
      vi.useFakeTimers();
      try {
        const { runner, scope } = scopedRunner({ canScope: true, selectionSpansLines: true });
        let changed: () => void = () => {};
        let setTarget: (key: string) => void = () => {};
        const { host } = mountComponent(FindReplacePanelHarness, {
          runner: runner as unknown as EditorCommandRunner,
          expose: () => {},
          exposeTarget: (fn: typeof setTarget) => { setTarget = fn; },
          subscribeTargetChanges: (listener: () => void) => {
            changed = listener;
            return () => {};
          },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(toggle(host).getAttribute("aria-pressed")).toBe("true");

        scope.active = false;
        changed();
        await vi.advanceTimersByTimeAsync(0);
        expect(toggle(host).getAttribute("aria-pressed")).toBe("false");

        toggle(host).click();
        await vi.advanceTimersByTimeAsync(0);
        expect(toggle(host).getAttribute("aria-pressed")).toBe("true");
        runner.setSearchScope.mockClear();
        setTarget("doc-b:editor");
        await vi.advanceTimersByTimeAsync(0);
        expect(runner.setSearchScope).toHaveBeenCalledWith(false);
        expect(toggle(host).getAttribute("aria-pressed")).toBe("false");
        expect(runner.setSearchQuery.mock.lastCall?.[0].inSelection).toBeFalsy();
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not offered in a read-only preview", async () => {
      const { runner } = scopedRunner({ canScope: true, selectionSpansLines: true });
      const { host } = mountPanel({ findQuery: "foo", readOnly: true }, runner);
      await tick();
      expect(toggle(host)).toBeNull();
      expect(runner.setSearchScope).not.toHaveBeenCalledWith(true);
    });
  });
});
