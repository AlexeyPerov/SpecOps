import { afterEach, beforeEach, expect, it } from "vitest";
import { tick } from "svelte";
import { mockNavigatorPlatform } from "../test/helpers";
import { mountComponent } from "./_testComponentMount";
import KeyboardShortcutsSettings from "./KeyboardShortcutsSettings.svelte";
import { appState } from "../state/appState";

let restorePlatform: () => void = () => {};
beforeEach(() => {
  restorePlatform = mockNavigatorPlatform("MacIntel");
});
afterEach(() => {
  appState.resetCommandBinding("tab.next");
  restorePlatform();
});

function rowFor(host: HTMLElement, label: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>(".shortcuts-row")].find(
    (entry) => entry.querySelector(".shortcuts-label")?.textContent === label,
  );
  if (!row) throw new Error(`No shortcut row for ${label}`);
  return row;
}

function alternates(row: HTMLElement): string[] {
  return [...row.querySelectorAll(".shortcuts-alternate")].map((kbd) => kbd.textContent!.trim());
}

it("shows extra macOS shortcuts beside the main one", async () => {
  const { host } = mountComponent(KeyboardShortcutsSettings, {});
  await tick();
  const nextTab = rowFor(host, "Next Tab");
  expect(nextTab.querySelector(".shortcuts-binding")?.textContent?.trim()).toBe("⌘⇧]");
  expect(alternates(nextTab)).toEqual(["⌃Tab"]);
  expect(alternates(rowFor(host, "Previous Tab"))).toEqual(["⌃⇧Tab"]);
  expect(alternates(rowFor(host, "Find Next"))).toEqual(["F3"]);
  expect(alternates(rowFor(host, "Save"))).toEqual([]);
});

it("hides the extra shortcut once the command is rebound", async () => {
  const { host } = mountComponent(KeyboardShortcutsSettings, {});
  await tick();
  appState.updateCommandBinding("tab.next", { mac: "Cmd+Alt+N" });
  await tick();
  expect(alternates(rowFor(host, "Next Tab"))).toEqual([]);
  appState.resetCommandBinding("tab.next");
  await tick();
  expect(alternates(rowFor(host, "Next Tab"))).toEqual(["⌃Tab"]);
});
