#!/usr/bin/env python3
"""Every item in the tab, folder and sidebar right-click menus works.

For each menu, the test right-clicks its target the way you would (a trusted
contextmenu event), lists every visible item, submenus included, and then
chooses each one in turn from a fresh sidebar: two tabs, one of them in a
folder. An item passes when choosing it raises no error from Lima's code and
shows no failure toast. Dialogs, panels and windows it opens are closed
before the next item.

  python3 browser/tests/context_menus.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script
from browser_parity import COMMON

HELPERS = COMMON + r"""
const SPACE = () => gZenWorkspaces.activeWorkspace;
const tabRow = tab => tab;
async function reset() {
  for (const node of document.querySelectorAll("panel[panelopen='true'], menupopup[open]")) node.hidePopup?.();
  for (const win of Services.wm.getEnumerator("navigator:browser")) if (win !== window) win.close();
  for (const win of Services.wm.getEnumerator(null)) if (win !== window && !win.closed && win.document?.documentElement?.localName === "dialog") win.close();
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  document.activeElement?.blur?.();
  await wait(150);
  const keep = gBrowser.addTrustedTab("about:blank");
  keep.setAttribute("zen-workspace-id", SPACE());
  gBrowser.selectedTab = keep;
  await until(() => gBrowser.selectedTab === keep && gBrowser.selectedBrowser === keep.linkedBrowser, 2000);
  for (const folder of [...document.querySelectorAll("zen-folder")]) { try { await folder.delete?.(); } catch {} }
  gBrowser.removeTabs([...gBrowser.tabs].filter(tab => tab !== keep && !tab.hasAttribute("zen-empty-tab")), { animate: false, skipPermitUnload: true });
  await wait(300);
  const open = url => { const tab = gBrowser.addTrustedTab(url); tab.setAttribute("zen-workspace-id", SPACE()); return tab; };
  const one = open("about:robots");
  const two = open("about:mozilla");
  const inside = open("about:license");
  const folder = gZenFolders.createFolder([inside], { label: "Test folder", workspaceId: SPACE() });
  gBrowser.selectedTab = one;
  await wait(500);
  return { one, two, folder, inside };
}
function rightClick(node) {
  let x, y;
  if (node.point) [x, y] = node.point;
  else {
    node.scrollIntoView?.({ block: "nearest" });
    const rect = node.getBoundingClientRect();
    x = rect.left + Math.min(20, rect.width / 2);
    y = rect.top + rect.height / 2;
  }
  for (const type of ["mousedown", "contextmenu", "mouseup"]) {
    window.synthesizeMouseEvent(type, x, y, { button: 2, buttons: type === "mouseup" ? 0 : 2, clickCount: 1 },
      { toWindow: true, isDOMEventSynthesized: false });
  }
}
const TARGETS = {
  tab: { menu: "tabContextMenu", node: s => s.one },
  folder: { menu: "zenFolderActions", node: s => s.folder.labelElement ?? s.folder.querySelector(".tab-group-label") ?? s.folder },
  // The empty space under the tabs, as you'd right-click it.
  sidebar: { menu: "lima-sidebar-menu", node: () => {
    const box = document.getElementById("navigator-toolbox").getBoundingClientRect();
    return { point: [box.left + 60, box.bottom - 120] };
  } },
};
async function openMenu(kind, state) {
  const { menu, node } = TARGETS[kind];
  const popup = document.getElementById(menu);
  rightClick(node(state));
  await until(() => popup.state === "open", 3000);
  await wait(150);
  return popup;
}
const visible = popup => [...popup.children].filter(item => ["menuitem", "menu"].includes(item.localName) && !item.hidden
  && getComputedStyle(item).display !== "none");
const name = item => item.getAttribute("label") || item.label || item.id;
async function openSubmenu(item) {
  item.openMenu(true);
  const sub = item.menupopup;
  await until(() => sub?.state === "open", 2000);
  await wait(120);
  return sub;
}
"""

LIST = HELPERS + r"""
const [KIND] = arguments;
run(async () => {
  await ready();
  const state = await reset();
  const popup = await openMenu(KIND, state);
  if (popup.state !== "open") return { error: `${KIND} menu didn't open` };
  const items = [];
  for (const item of visible(popup)) {
    if (item.localName === "menu") {
      const sub = await openSubmenu(item);
      for (const child of visible(sub)) if (child.localName === "menuitem") items.push([name(item), name(child), child.disabled]);
      sub.hidePopup();
      await wait(80);
    } else items.push([null, name(item), item.disabled]);
  }
  popup.hidePopup();
  return items;
});
"""

CHOOSE = HELPERS + r"""
const [KIND, PARENT, LABEL] = arguments;
run(async () => {
  const state = await reset();
  const errors = [];
  const listener = { observe(message) {
    if (!(message instanceof Ci.nsIScriptError) || !(message.flags === 0 || message.flags & Ci.nsIScriptError.errorFlag)) return;
    if (/resource:\/\/lima|lima-ui/.test(`${message.sourceName} ${message.stack ?? ""}`) || /\[lima\]/.test(message.errorMessage)) errors.push(`${message.errorMessage} @ ${message.sourceName}:${message.lineNumber} ${String(message.stack ?? "").split("\n").slice(0, 4).join(" < ")}`);
  } };
  Services.console.registerListener(listener);
  try {
    let popup = await openMenu(KIND, state);
    if (popup.state !== "open") return { error: "menu didn't open" };
    if (PARENT) {
      const parent = visible(popup).find(item => name(item) === PARENT);
      if (!parent) return { skipped: "submenu gone" };
      popup = await openSubmenu(parent);
    }
    const item = visible(popup).find(node => name(node) === LABEL);
    if (!item) return { skipped: "not shown this time" };
    if (item.disabled) { document.getElementById(TARGETS[KIND].menu).hidePopup(); return { skipped: "disabled" }; }
    popup.activateItem(item);
    await wait(900);
    const bad = [...document.querySelectorAll("#lima-toasts > .lima-toast[data-tone='bad']")].map(node => node.textContent.trim());
    return { errors, bad };
  } finally {
    Services.console.unregisterListener(listener);
    for (const node of document.querySelectorAll("panel[panelopen='true'], menupopup[open]")) node.hidePopup?.();
    // A rename field or a dialog the item opened.
    press("Escape");
  }
});
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-context-menus-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        failures, report = [], {}
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            for kind in ["tab", "folder", "sidebar"]:
                items = run_script(lima.send, "chrome", LIST, [kind])
                if isinstance(items, dict) or not items:
                    failures.append(f"{kind}: {items}")
                    continue
                report[kind] = {}
                for parent, label, disabled in items:
                    key = f"{parent} ▸ {label}" if parent else label
                    if disabled:
                        report[kind][key] = "disabled here"
                        continue
                    result = run_script(lima.send, "chrome", CHOOSE, [kind, parent, label])
                    if result.get("error") or result.get("errors") or result.get("bad"):
                        failures.append(f"{kind} › {key}: {result}")
                        report[kind][key] = "FAILED"
                    else:
                        report[kind][key] = result.get("skipped", "ok")
            print(json.dumps(report, indent=1, ensure_ascii=False))
            counts = {kind: sum(1 for value in items.values() if value == "ok") for kind, items in report.items()}
            if any(counts.get(kind, 0) < minimum for kind, minimum in {"tab": 8, "folder": 6, "sidebar": 5}.items()):
                failures.append(f"too few items exercised: {counts}")
            if failures:
                raise RuntimeError("\n".join(failures))
            print(f"Every menu item worked: {counts}")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
