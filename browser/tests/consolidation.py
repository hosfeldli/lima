#!/usr/bin/env python3
"""Consolidation: no retired feature has an entry point in packaged Lima.

Lima 6 removed built-in AI, workspaces, Spaces, the terminal, Image and
Screenshot Studio and dictation. This checks what a person can reach:
  - ⌘K's commands, the menu bar and Lima's toolbar and sidebar buttons name
    none of them;
  - every old about:lima address opens a page that says where that work
    lives now (or the page that replaced it), never a blank start page.
The runtime's bridge methods, capability manifest and MCP catalog are
checked natively (ConsolidationTests.swift).

  python3 browser/tests/consolidation.py build/Lima.app
"""
import json
from pathlib import Path
import re
import sys
import tempfile

from lima_fixture import Lima

RETIRED = re.compile(r"\b(chat|agents?|workspaces?|spaces?|terminal|studio|dictat\w*|companion|quick ask|ask lima|delegate|orchestrat\w*)\b", re.I)
# Zen's own wording that legitimately uses these words.
# "Spaces Are Folders and Containers" explains where Spaces went; it opens none.
ALLOWED = re.compile(r"(Move to Space|Workspace|Spaces?)\b.*(Zen|zen)|^Space$|^spaces Spaces Are Folders and Containers$", re.I)

CHROME = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 160 && !window.limaAttached; i++) await wait(100);
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const commands = LimaCommands.list({ win: window, isPrivate: false }).map(command => `${command.id} ${command.title ?? ""}`);
  const visible = node => node.getBoundingClientRect().width > 0 && !node.closest("[hidden], [collapsed='true']");
  const menubar = [...document.querySelectorAll("#main-menubar > menu")].filter(menu => !menu.hidden).flatMap(menu =>
    [menu.getAttribute("label"), ...[...menu.querySelectorAll("menuitem, menu")].filter(item => !item.hidden && !item.collapsed && !item.id.startsWith("zen-")).map(item => item.getAttribute("label"))])
    .filter(Boolean);
  const buttons = [...document.querySelectorAll("[id^='lima-'] button, button[id^='lima-'], toolbarbutton[id^='lima-']")]
    .filter(visible).map(node => node.getAttribute("aria-label") || node.getAttribute("title") || node.textContent.trim()).filter(Boolean);
  return { commands, menubar, buttons };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CONTENT = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 60 && !document.querySelector("#app h1, #app .bar, #app main *"); i++) await wait(100);
  await wait(300);
  const heading = [...document.querySelectorAll("#app h1")].find(node => node.checkVisibility());
  return { heading: heading?.textContent ?? "", title: document.title,
    buttons: [...document.querySelectorAll("#app button")].map(button => button.textContent.trim()).filter(Boolean).slice(0, 6) };
})().then(done, error => done({ error: String(error) }));
"""

# Each old address and a word the page it opens must show.
ROUTES = {
    "about:lima?view=workspaces": "folders",
    "about:lima?view=agents": "AI agents",
    "about:lima?view=terminal": "terminal",
    "about:lima?terminal=1": "terminal",
    "about:lima?view=studio": "Screenshot Studio",
    "about:lima?view=image": "Image Studio",
    "about:lima?view=schedules": "Automations",  # a tool of their own (round 7)
    "about:lima?view=chat": "Data",
    "about:lima?view=activity": "Command History",
}


def main(app):
    failures = []
    with tempfile.TemporaryDirectory(prefix="lima-consolidation-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            found = lima.run(CHROME)
            if found.get("error"):
                raise RuntimeError(found)
            for kind in ("commands", "menubar", "buttons"):
                hits = [text for text in found[kind] if RETIRED.search(text) and not ALLOWED.search(text)]
                if hits:
                    failures.append(f"{kind} still offer retired features: {hits}")
            pages = {}
            lima.send("Marionette:SetContext", {"value": "content"})
            for url, expected in ROUTES.items():
                lima.send("WebDriver:Navigate", {"url": url})
                page = lima.send("WebDriver:ExecuteAsyncScript", {"script": CONTENT, "args": [], "newSandbox": True})["value"]
                pages[url] = page
                text = " ".join([page.get("heading", ""), page.get("title", ""), *page.get("buttons", [])])
                if expected.lower() not in text.lower():
                    failures.append(f"{url} opened {page}, which doesn't mention {expected!r}")
            print(json.dumps({"commands": len(found["commands"]), "menuItems": len(found["menubar"]), "buttons": found["buttons"], "pages": pages}, indent=2))
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if failures:
        raise SystemExit("Consolidation failed:\n  " + "\n  ".join(failures))
    print("No retired feature has an entry point; old addresses lead somewhere useful.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
