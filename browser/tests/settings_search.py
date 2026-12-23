#!/usr/bin/env python3
"""Every setting can be found, in a packaged Lima.

For each Settings pane, every card title, labelled control and named
button is typed into Search settings, and its pane has to show; a search
shows only the matching rows, with the words marked and the first in view
("cookies" lands on Cookies). Also:
icon-only controls carry a name (a tooltip or label), each pane keeps its
extras behind at most one Advanced, and every built-in ⌘K command has a
description and at least one alias.

  python3 browser/tests/settings_search.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]
PANES = ["general", "appearance", "browsing", "organization", "notes", "shortcuts", "integrations", "privacy", "data", "about"]

READY = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(r => setTimeout(r, 250));
  await gZenStartup.promiseInitialized;
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const builtins = LimaCommands.list({ isPrivate: false }).filter(command => !command.mcp && !command.id.startsWith("automation:"));
  return {
    count: builtins.length,
    noDescription: builtins.filter(command => !String(command.description ?? "").trim()).map(command => command.id),
    noAlias: builtins.filter(command => !(command.aliases ?? []).length).map(command => command.id),
  };
})().then(done, error => done({ error: String(error) }));
"""

# Names a pane shows for its settings: card titles, labels and labelled controls.
NAMES = r"""
const pane = [...document.querySelectorAll(".settings-pane")].find(node => !node.hidden);
if (!pane) return null;
const clean = text => String(text ?? "").replace(/\s+/g, " ").trim();
const names = new Set();
for (const node of pane.querySelectorAll("h2, summary")) names.add(clean(node.textContent));
for (const node of pane.querySelectorAll("label")) {
  const own = clean([...node.childNodes].filter(child => child.nodeType === 3 || child.localName === "span").map(child => child.textContent).join(" "));
  if (own) names.add(own);
}
for (const node of pane.querySelectorAll("input:not([type=hidden]), select, textarea")) {
  if (node.getAttribute("aria-label")) names.add(clean(node.getAttribute("aria-label")));
}
for (const node of pane.querySelectorAll("button")) { const text = clean(node.textContent); if (text.length > 2) names.add(text); }
const unnamed = [...pane.querySelectorAll("button, select, input:not([type=hidden]):not([type=checkbox]), textarea")]
  .filter(node => !clean(node.textContent) && !node.getAttribute("aria-label") && !node.getAttribute("title") && !node.getAttribute("placeholder")
    && !node.closest("label")?.textContent.trim() && !node.id)
  .map(node => node.outerHTML.slice(0, 120));
const advanced = [...pane.querySelectorAll("details > summary")].filter(node => clean(node.textContent) === "Advanced").length;
return { names: [...names].filter(name => name.length >= 3 && name.length <= 80 && !/^\d/.test(name)), unnamed, advanced };
"""

SEARCH = r"""
const [text, pane] = arguments;
const search = document.querySelector(".settings-header input[type=search]");
search.value = text;
search.dispatchEvent(new Event("input", { bubbles: true }));
const shown = [...document.querySelectorAll(".settings-pane")].filter(node => !node.hidden).map(node => node.getAttribute("aria-label"));
return shown;
"""

# Only the matching rows, marked, with the first in view (the usability review's #3).
NARROW = r"""
const [text] = arguments;
const search = document.querySelector(".settings-header input[type=search]");
search.value = text;
search.dispatchEvent(new Event("input", { bubbles: true }));
const shown = node => node.offsetParent !== null || node.getClientRects().length > 0;
const content = document.querySelector(".settings-content");
const cards = [...content.querySelectorAll(".settings-pane:not([hidden]) .card")].filter(shown);
const marks = [...content.querySelectorAll("mark.settings-match")].filter(shown);
const box = content.getBoundingClientRect();
const first = marks[0]?.getBoundingClientRect();
const rows = [...content.querySelectorAll(".settings-pane:not([hidden]) :is(.row, label.toggle, .browser-setting)")].filter(shown);
return { cards: cards.map(card => card.querySelector(":scope > h2")?.textContent), rows: rows.length, marks: marks.length,
  marked: marks.slice(0, 5).map(mark => mark.closest(".row, label, li, p, h2")?.textContent.trim().slice(0, 60)),
  firstInView: !!first && first.top >= box.top && first.bottom <= box.bottom,
  cookies: rows.some(row => /^Cookies/.test(row.textContent.trim())) };
"""
CLEAR = r"""
const search = document.querySelector(".settings-header input[type=search]");
search.value = "";
search.dispatchEvent(new Event("input", { bubbles: true }));
return { marks: document.querySelectorAll("mark.settings-match").length, hidden: document.querySelectorAll("[data-search-hidden]").length };
"""


def main(app):
    failures, results = [], {}
    labels = dict(general="General", appearance="Appearance", browsing="Browsing", organization="Organization", notes="Notes",
                  shortcuts="Shortcuts", integrations="Integrations", privacy="Privacy & Security", data="Data & Backup", about="About Lima")
    with tempfile.TemporaryDirectory(prefix="lima-settings-search-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            commands = run_script(lima.send, "chrome", READY, [])
            results["commands"] = commands
            if commands.get("noDescription"):
                failures.append(f"commands without a description: {commands['noDescription']}")
            if commands.get("noAlias"):
                failures.append(f"commands without an alias: {commands['noAlias']}")
            lima.send("Marionette:SetContext", {"value": "content"})
            names = {}
            for pane in PANES:
                lima.send("WebDriver:Navigate", {"url": f"about:lima?view=integrations&section={pane}"})
                time.sleep(2.0)  # cards fill in once the runtime answers
                found = lima.send("WebDriver:ExecuteScript", {"script": NAMES, "args": []})["value"]
                names[pane] = found["names"]
                if found["unnamed"]:
                    failures.append(f"{pane}: controls with no name or tooltip: {found['unnamed']}")
                if found["advanced"] > 1:
                    failures.append(f"{pane}: {found['advanced']} Advanced sections (keep one)")
            # One fresh page, searched for every name (panes not opened yet included).
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=general"})
            time.sleep(1.0)
            missed, checked = [], 0
            for pane, found in names.items():
                for name in found:
                    shown = lima.send("WebDriver:ExecuteScript", {"script": SEARCH, "args": [name, pane]})["value"]
                    checked += 1
                    if labels[pane] not in shown:
                        missed.append(f"{pane}: “{name}” → {shown}")
            results["checked"] = checked
            narrow = {}
            for text in ("cookies", "download", "clear history"):
                narrow[text] = lima.send("WebDriver:ExecuteScript", {"script": NARROW, "args": [text]})["value"]
            narrow["cleared"] = lima.send("WebDriver:ExecuteScript", {"script": CLEAR, "args": []})["value"]
            results["narrow"] = narrow
            cookies = narrow["cookies"]
            if not (cookies["cookies"] and cookies["marks"] and cookies["firstInView"] and cookies["rows"] <= 12):
                failures.append(f"cookies doesn't narrow to its rows, marked and in view: {cookies}")
            for text in ("download", "clear history"):
                if not (narrow[text]["marks"] and narrow[text]["rows"] <= 15 and narrow[text]["firstInView"]):
                    failures.append(f"{text} doesn't narrow to its rows: {narrow[text]}")
            if narrow["cleared"]["marks"] or narrow["cleared"]["hidden"]:
                failures.append(f"clearing the search leaves marks or hidden rows: {narrow['cleared']}")
            if missed:
                failures.append("not found by Search settings:\n  " + "\n  ".join(missed))
        finally:
            lima.shut_down()
    print(json.dumps(results, indent=2, ensure_ascii=False))
    if failures:
        print("\nFailed:\n" + "\n".join(failures))
        sys.exit(1)
    print(f"settings search: all {results['checked']} settings found; every control has a name")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/Lima.app"))
