#!/usr/bin/env python3
"""The sidebar for VoiceOver and the keyboard, in the packaged browser:

- Every control Lima adds to the sidebar (the Tabs header, the utility bar,
  the dock, toasts) has a name that VoiceOver reads, taken from the
  accessibility tree itself.
- The arrow keys move through the sidebar's rows, folders included, and
  Return or Space opens the row you're on.
- A control focused from the keyboard shows a focus ring.

  python3 browser/tests/sidebar_access.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script
from browser_parity import COMMON

SCENARIO = COMMON + r"""
run(async () => {
  await ready();
  const out = {};
  const space = gZenWorkspaces.activeWorkspace;
  const open = url => { const tab = gBrowser.addTrustedTab(url); tab.setAttribute("zen-workspace-id", space); return tab; };
  const tabs = ["about:robots", "about:mozilla", "about:license"].map(open);
  const folder = gZenFolders.createFolder([open("about:credits")], { label: "Reading", workspaceId: space });
  gBrowser.selectedTab = tabs[0];
  const { showToast } = ChromeUtils.importESModule("resource://lima/LimaToast.sys.mjs");
  showToast(window, { title: "Saved", detail: "to Notebook", undo: () => {} });
  await wait(800);

  // Names, as VoiceOver gets them.
  const service = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
  await wait(500);
  const controls = [...document.querySelectorAll(
    "#lima-dock button, #lima-dock [role='button'], .lima-dock-rail button, .lima-dock-rail toolbarbutton, .lima-tabs-bar button, .lima-tabs-bar toolbarbutton, #lima-toasts button, #lima-utility-bar button, #lima-utility-bar toolbarbutton, #zen-sidebar-foot-buttons toolbarbutton, #zen-sidebar-foot-buttons button")]
    .filter(node => node.getBoundingClientRect().width > 0 && !node.closest("[hidden]"));
  const unnamed = [];
  for (const node of controls) {
    let name = "";
    try { name = service.getAccessibleFor(node)?.name ?? ""; } catch {}
    if (!name.trim()) unnamed.push(node.id || `${node.localName}.${[...node.classList].join(".")}`);
  }
  out.controls = controls.length;
  out.unnamed = unnamed;

  // Arrow keys through the rows.
  const container = gBrowser.tabContainer;
  tabs[0].focus();
  container.ariaFocusedItem = tabs[0];
  await wait(200);
  const visited = [];
  for (let i = 0; i < 4; i++) {
    press("ArrowDown");
    await wait(120);
    const item = container.ariaFocusedItem;
    visited.push(item ? (item.label || item.getAttribute?.("label") || item.localName) : null);
  }
  out.visited = visited;
  // As in Firefox, an arrow opens the next tab; on a folder, Return opens or closes it.
  gBrowser.selectedTab = tabs[0];
  tabs[0].focus();
  container.ariaFocusedItem = tabs[0];
  press("ArrowDown");
  await wait(250);
  out.arrowOpens = gBrowser.selectedTab === tabs[1];
  const label = folder.labelElement ?? folder.querySelector(".tab-group-label");
  const before = folder.collapsed;
  container.ariaFocusedItem = label;
  press("Enter");
  await wait(500);
  out.returnToggles = folder.collapsed !== before;

  // A focus ring on a control focused from the keyboard.
  const button = document.querySelector(".lima-tabs-bar-clear") ?? controls[0];
  button.focus({ focusVisible: true });
  await wait(200);
  const style = getComputedStyle(button);
  out.ringSeen = { control: button.className || button.id, focused: document.activeElement === button, focusVisible: button.matches(":focus-visible"), boxShadow: style.boxShadow, outline: `${style.outlineStyle} ${style.outlineWidth}`, hidden: !button.checkVisibility?.() };
  out.ring = (style.boxShadow !== "none" || (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0)) ? button.className || button.id : null;
  button.blur();
  // Empty state: with no temporary tabs, the Tabs header takes no space.
  const header = () => [...document.querySelectorAll(".pinned-tabs-container-separator[lima-tabs-bar]")].find(node => node.closest("zen-workspace[active]")) ?? document.querySelector(".pinned-tabs-container-separator[lima-tabs-bar]");
  out.headerWithTabs = Math.round(header()?.getBoundingClientRect().height ?? 0);
  const keep = gBrowser.tabs.find(tab => tab.group === folder);
  gBrowser.selectedTab = keep;
  gBrowser.removeTabs(gBrowser.tabs.filter(tab => !tab.group?.isZenFolder && !tab.hasAttribute("zen-empty-tab") && !tab.pinned), { animate: false });
  await wait(800);
  out.headerEmpty = Math.round(header()?.getBoundingClientRect().height ?? 0);
  return out;
});
"""

CODES_PATCH = 'const CODES = { ArrowDown: ["ArrowDown", 40], ArrowUp: ["ArrowUp", 38], '


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-sidebar-access-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            result = run_script(lima.send, "chrome", SCENARIO.replace("const CODES = { ", CODES_PATCH, 1))
            print(json.dumps(result, indent=1))
            problems = []
            if result.get("error"):
                problems.append(result["error"])
            if result.get("controls", 0) < 4 or result.get("unnamed"):
                problems.append(f"controls without a name: {result.get('unnamed')} (of {result.get('controls')})")
            visited = result.get("visited") or []
            if len([item for item in visited if item]) < 3 or len(set(visited)) < 3:
                problems.append(f"arrow keys didn't move through the rows: {visited}")
            if not (result.get("arrowOpens") and result.get("returnToggles")):
                problems.append("an arrow didn't open the next tab, or Return didn't open or close a folder")
            if not (result.get("headerWithTabs", 0) > 0 and result.get("headerEmpty") == 0):
                problems.append(f"the Tabs header should take no space with no temporary tabs: {result}")
            if not result.get("ring"):
                problems.append("no focus ring on a keyboard-focused control")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("The sidebar's controls have names, rows follow the arrow keys and focus shows.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
