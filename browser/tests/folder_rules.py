#!/usr/bin/env python3
"""Verify preview, filing, and Undo over a real sidebar hierarchy."""
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima


RULES = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { openFolderRules } = ChromeUtils.importESModule("resource://lima/LimaFolderRules.sys.mjs");
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const space = gZenWorkspaces.activeWorkspace;
  const folder = gZenFolders.createFolder([], { label: "Reference", workspaceId: space, collapsed: true });
  const tab = (url, title) => {
    const row = gBrowser.addTab(url, { createLazyBrowser: true, inBackground: true, lazyTabTitle: title,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    row.setAttribute("zen-workspace-id", space);
    return row;
  };
  const first = tab("https://docs.example.com/docs/one", "Reference one");
  const other = tab("https://docs.example.com/other/two", "Second");
  const arranged = tab("https://docs.example.com/docs/manual", "Manual arrangement");
  const manualFolder = gZenFolders.createFolder([arranged], { label: "My arrangement", workspaceId: space });
  await wait(700);
  openFolderRules(window, folder);
  const form = document.querySelector(".lima-folder-rule-form");
  const [domain, path] = form.querySelectorAll("input");
  const enable = [...form.querySelectorAll("button")].find(button => button.textContent === "Enable Rule");
  const required = enable.disabled;
  domain.value = "example.com";
  path.value = "https://*/docs/*";
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  const predicted = !enable.disabled && form.querySelector("[role=status]").textContent.includes(first.label) && form.querySelector("[role=status]").textContent.startsWith("1 matching tab");
  const untouchedBeforeSave = !first.group;
  enable.click();
  const result = await LimaTabCleanup.tidy(window);
  const filed = result.filed === 1 && first.group === folder && !other.group &&
    arranged.group === manualFolder && folder.collapsed;
  await LimaTabCleanup.undo(window, result.id);
  const restored = !first.pinned && !first.group && arranged.group === manualFolder && !other.group;
  // Filed once, never again: a second copy of the page (another container,
  // a tracking parameter) closes as a duplicate with Undo instead of being
  // filed beside it, and the copy you're on stays where it is.
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const once = await LimaTabCleanup.tidy(window);
  const copy = gBrowser.addTab("https://docs.example.com/docs/one?utm_source=mail", { createLazyBrowser: true, inBackground: true,
    lazyTabTitle: "Reference one", userContextId: 1, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  copy.setAttribute("zen-workspace-id", space);
  const current = tab("https://docs.example.com/docs/one", "Reference one");
  const before = gBrowser.selectedTab;
  gBrowser.selectedTab = current;
  await wait(500);
  const held = () => [...folder.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].filter(row => row.isConnected && !row.closing);
  const twice = await LimaTabCleanup.tidy(window);
  const noRefile = once.filed === 1 && first.group === folder && twice.filed === 0 && twice.closed === 1 && twice.duplicates === 1 &&
    (!copy.isConnected || copy.closing) && current.isConnected && current.group !== folder && held().length === 1;
  await LimaTabCleanup.undo(window, twice.id);
  const back = gBrowser.tabs.filter(row => !row.closing && (tabURL(row) ?? "").includes("utm_source=mail"));
  const copyBack = back.length === 1 && back[0].group !== folder && held().length === 1;
  gBrowser.selectedTab = before;
  gBrowser.removeTabs([...back, current], { animate: false });
  const refileDetail = noRefile && copyBack ? null : { once, twice, folder: held().map(row => tabURL(row)), back: back.length,
    copy: { connected: copy.isConnected, closing: copy.closing, group: copy.group?.label ?? null }, current: { connected: current.isConnected, group: current.group?.label ?? null } };
  const dropFolder = gZenFolders.createFolder([], { label: "Shopping", workspaceId: space });
  const row = dropFolder.querySelector(":scope > .tab-group-label-container");
  const drop = tabs => {
    const bounds = row.getBoundingClientRect();
    const event = new MouseEvent("drop", { bubbles: true, cancelable: true,
      clientX: bounds.x + 10, clientY: bounds.y + bounds.height / 2 });
    Object.defineProperty(event, "dataTransfer", {
      value: { mozItemCount: tabs.length, mozGetDataAt: (_, index) => tabs[index] },
    });
    row.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const apples = tab("https://store.example.com/apples", "Apples");
  const pears = tab("https://store.example.com/pears", "Pears");
  const oranges = tab("https://store.example.com/oranges", "Oranges");
  await wait(500);
  const firstDrop = drop([apples, pears]);
  const mask = () => [...document.querySelectorAll("#lima-action-notice button")].find(button => button.textContent === "Remember Rule…");
  const noFirstPrompt = !mask();
  const secondDrop = drop([oranges]);
  const dropFiled = firstDrop && secondDrop && [apples, pears, oranges].every(item => item.group === dropFolder);
  mask()?.click();
  await wait(400);
  const suggested = document.querySelector(".lima-folder-rule-form");
  // The editor opens filled in and previewing, and saves nothing until you enable it.
  const suggestion = noFirstPrompt && suggested?.querySelector("input")?.value === "store.example.com" &&
    !!suggested.querySelector("[role=status]")?.textContent && !Services.prefs.getStringPref("lima.folders.rules", "").includes(dropFolder.id);
  document.querySelector("#lima-action-notice button[aria-label='Dismiss']")?.click();
  const noSilentRules = !(Services.prefs.getStringPref("lima.folders.rules", "").includes(dropFolder.id));
  // A rule shows as a dot on its folder.
  await wait(200);
  const ruleDot = folder.hasAttribute("lima-rule") && !dropFolder.hasAttribute("lima-rule");
  // Declining is permanent for that site, in any folder.
  const otherFolder = gZenFolders.createFolder([], { label: "Fruit", workspaceId: space });
  const fruit = ["kiwi", "plum", "fig", "lime"].map(name => tab(`https://fruit.example.com/${name}`, name));
  await wait(500);
  const dropOn = (target, tabs) => {
    const label = target.querySelector(":scope > .tab-group-label-container");
    const bounds = label.getBoundingClientRect();
    const event = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: bounds.x + 10, clientY: bounds.y + bounds.height / 2 });
    Object.defineProperty(event, "dataTransfer", { value: { mozItemCount: tabs.length, mozGetDataAt: (_, index) => tabs[index] } });
    label.dispatchEvent(event);
  };
  const decline = () => [...document.querySelectorAll("#lima-action-notice button")].find(button => button.textContent === "Not for This Site");
  dropOn(otherFolder, [fruit[0]]);
  dropOn(otherFolder, [fruit[1]]);
  const offered = !!decline();
  decline()?.click();
  const again = gZenFolders.createFolder([], { label: "More fruit", workspaceId: space });
  await wait(300);
  dropOn(again, [fruit[2]]);
  dropOn(again, [fruit[3]]);
  const declined = offered && !decline() && !mask();
  const group = [tab("https://example.test/first", "First"), tab("https://example.test/second", "Second")];
  gBrowser.selectedTab = group[0];
  for (const row of group) gBrowser.addToMultiSelectedTabs(row);
  await wait(250);
  const selected = gBrowser.selectedTabs.length;
  document.getElementById("lima-tabctx-group").dispatchEvent(new Event("command", { bubbles: true }));
  await wait(300);
  const grouped = group[0].group?.localName === "tab-group" && group[0].group === group[1].group &&
    !group[0].group.hasAttribute("lima-automatic-group") && group.every(row => !row.pinned);
  const undo = [...document.querySelectorAll("#lima-action-notice button")].find(button => button.textContent === "Undo");
  undo?.click();
  await wait(400);
  const manualUndo = group.every(row => !row.group && !row.pinned);
  gBrowser.clearMultiSelectedTabs();
  gBrowser.selectedTab = group[0];
  for (const row of group) gBrowser.addToMultiSelectedTabs(row);
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.open(window, "group selected tabs", { target: "commands" });
  const commandRow = () => document.querySelector('#lima-search-results [data-key="cmd:group-selection"]');
  for (let i = 0; i < 30 && !commandRow(); i++) await wait(100);
  commandRow()?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  await wait(300);
  const paletteGrouped = group[0].group?.localName === "tab-group" && group[0].group === group[1].group;
  return { required, predicted, untouchedBeforeSave, filed, restored, noRefile, copyBack, dropFiled, suggestion, noSilentRules, ruleDot, declined, grouped, manualUndo, paletteGrouped,
    ...(refileDetail ? { refileDetail } : {}),
    ...(!grouped ? { selection: selected, groupTypes: group.map(row => row.group?.localName ?? ""), pinned: group.map(row => row.pinned) } : {}) };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

# Folder colours: the row is tinted, a subfolder inherits until it has its
# own colour, Default returns it to inheriting, and the menu offers nine.
COLORS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { setFolderColor } = ChromeUtils.importESModule("resource://lima/LimaFolderIcons.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const space = gZenWorkspaces.activeWorkspace;
  const parent = gZenFolders.createFolder([], { label: "Projects", workspaceId: space });
  await wait(200);
  const child = gZenFolders.createFolder([], { label: "Client", workspaceId: space, insertAfter: parent.groupContainer.lastElementChild });
  const grandchild = gZenFolders.createFolder([], { label: "Drafts", workspaceId: space, insertAfter: child.groupContainer.lastElementChild });
  await wait(300);
  const nested = grandchild.parentElement?.closest("zen-folder") === child && child.parentElement?.closest("zen-folder") === parent;
  setFolderColor(parent, "turquoise");
  await wait(100);
  const state = folder => [folder.getAttribute("lima-color"), folder.hasAttribute("lima-color-inherited")];
  const inherits = JSON.stringify([state(parent), state(child), state(grandchild)]) === JSON.stringify([["turquoise", false], ["turquoise", true], ["turquoise", true]]);
  const row = parent.querySelector(":scope > .tab-group-label-container");
  const tinted = getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)";
  const icon = getComputedStyle(row.querySelector(".tab-group-folder-icon"), "::after").backgroundColor;
  const ink = getComputedStyle(document.documentElement).getPropertyValue("--lima-folder-turquoise").trim();
  setFolderColor(child, "pink");
  await wait(100);
  const overrides = JSON.stringify([state(child), state(grandchild)]) === JSON.stringify([["pink", false], ["pink", true]]);
  setFolderColor(child, "default");
  await wait(100);
  const backToParent = JSON.stringify([state(child), state(grandchild)]) === JSON.stringify([["turquoise", true], ["turquoise", true]]);
  setFolderColor(parent, "default");
  await wait(100);
  const cleared = [parent, child, grandchild].every(folder => !folder.hasAttribute("lima-color") && !folder.hasAttribute("lima-color-inherited"));
  const menu = document.getElementById("lima-folder-color");
  const options = [...menu.querySelectorAll("menuitem")].map(item => item.getAttribute("value"));
  const palette = options.length === 10 && options[0] === "default" && options.includes("yellow") && options.includes("grey");
  return { nested, inherits, tinted, iconColored: !!ink && icon !== "rgba(0, 0, 0, 0)", overrides, backToParent, cleared, palette,
    ...(!inherits ? { states: [state(parent), state(child), state(grandchild)] } : {}) };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-rules-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(RULES)
            expected = {"required", "predicted", "untouchedBeforeSave", "filed", "restored", "noRefile", "copyBack", "dropFiled", "suggestion", "noSilentRules", "ruleDot", "declined", "grouped", "manualUndo", "paletteGrouped"}
            detail = result.pop("refileDetail", None)
            if detail:
                print(detail)
            if result.keys() != expected or not all(result.values()):
                raise RuntimeError(result)
            print("Folder Rules preview and filing, no refiling of a page already filed, multi-tab drops, opt-in rule suggestions, manual grouping, and Undo passed.")
            colors = lima.run(COLORS)
            expected = {"nested", "inherits", "tinted", "iconColored", "overrides", "backToParent", "cleared", "palette"}
            if colors.keys() != expected or not all(colors.values()):
                raise RuntimeError(colors)
            print("Folder colours tint the row and icon, subfolders inherit until set, and the palette has nine colours.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
