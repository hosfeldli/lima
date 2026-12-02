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
  const mask = () => [...document.querySelectorAll("#lima-action-notice button")].find(button => button.textContent === "Preview Rule");
  const noFirstPrompt = !mask();
  const secondDrop = drop([oranges]);
  const dropFiled = firstDrop && secondDrop && [apples, pears, oranges].every(item => item.group === dropFolder);
  mask()?.click();
  await wait(200);
  const suggested = document.querySelector(".lima-folder-rule-form");
  const suggestion = noFirstPrompt && suggested?.querySelector("input")?.value === "store.example.com" &&
    [...suggested.querySelectorAll("button")].find(button => button.textContent === "Enable Rule")?.disabled === true;
  document.querySelector("#lima-action-notice button[aria-label='Dismiss']")?.click();
  const noSilentRules = !(Services.prefs.getStringPref("lima.folders.rules", "").includes(dropFolder.id));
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
  return { required, predicted, untouchedBeforeSave, filed, restored, dropFiled, suggestion, noSilentRules, grouped, manualUndo, paletteGrouped,
    ...(!grouped ? { selection: selected, groupTypes: group.map(row => row.group?.localName ?? ""), pinned: group.map(row => row.pinned) } : {}) };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-rules-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(RULES)
            expected = {"required", "predicted", "untouchedBeforeSave", "filed", "restored", "dropFiled", "suggestion", "noSilentRules", "grouped", "manualUndo", "paletteGrouped"}
            if result.keys() != expected or not all(result.values()):
                raise RuntimeError(result)
            print("Folder Rules preview and filing, multi-tab drops, opt-in rule suggestions, manual grouping, and Undo passed.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
