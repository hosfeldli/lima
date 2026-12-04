#!/usr/bin/env python3
"""Browsing Rewind's restore choices in the packaged browser:

- A session of more than 12 pages shows what will come back first.
- Restore Into Folder… brings back only the pages you leave ticked, into a
  new folder you name, and leaves you on the tab you were on.
- ⌘-click chooses pages; Restore brings back just those.
- Save as Session… keeps chosen pages under a name, on the Saved shelf,
  past the timeline's retention (here one week) and a restart; Forget
  removes it.

    python3 browser/tests/rewind_sessions.py build/Lima.app [screenshot-dir]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima
from source_smoke import run_script

CHROME = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  await gZenWorkspaces.promiseInitialized;
  for (let tries = 0; tries < 80 && !window.limaRewind; tries++) await wait(100);
  BODY
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

SEED = """
const now = Date.now();
const entries = Array.from({ length: 15 }, (_, i) => ({ id: `trip-${i}`, url: `https://trip.example/page/${i}`, title: `Trip page ${i}`,
  at: now - 60_000 - i * 1000, reason: "closed" }));
// One from eight days ago, which a one-week timeline lets go.
entries.push({ id: "old-1", url: "https://old.example/", title: "Old page", at: now - 8 * 86_400_000, reason: "closed" });
await LimaBridge.request("browsing.record", { entries });
return { seeded: entries.length };
"""

FOLDERS = """
const folder = [...document.querySelectorAll("zen-folder")].find(item => item.label === args.name);
const tabs = folder ? [...folder.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].map(tab => tabURL(tab).split("/").at(-1)) : [];
return { found: !!folder, tabs: tabs.sort((a, b) => a - b), selected: tabURL(gBrowser.selectedTab), loose: [...gBrowser.tabs].filter(tab => !tab.closing && !tab.group && /trip.example/.test(tabURL(tab))).map(tab => tabURL(tab).split("/").at(-1)) };
"""

RETENTION = """
Services.prefs.setIntPref("lima.rewind.retentionDays", 7);
await wait(600);
const list = await LimaBridge.request("browsing.list", { limit: 100 });
return { old: list.some(entry => entry.id === "old-1"), saved: list.filter(entry => entry.reason === "saved").map(entry => entry.title).sort() };
"""

CONTENT = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = document.documentElement;
const until = async (test, tries = 120) => { for (let i = 0; i < tries && !test(); i++) await wait(50); return test(); };
const button = (scope, text) => [...scope.querySelectorAll("button")].find(node => node.textContent.trim() === text);
(async () => { BODY })().then(done, error => done({ error: String(error) }));
"""

WAIT_READY = """
await until(() => root.dataset.rewind === "complete" || root.dataset.rewind === "error", 300);
await wait(200);
return { state: root.dataset.rewind, sessions: document.querySelectorAll(".rw-session").length };
"""

PREVIEW = """
const session = document.querySelector(".rw-session");
button(session, "Restore Session").click();
await until(() => document.querySelector("dialog.rw-sheet[open]"));
const sheet = document.querySelector("dialog.rw-sheet[open]");
const result = { mode: root.dataset.rewindSheet, pages: sheet?.querySelectorAll(".rw-sheet-list input").length ?? 0,
  action: sheet?.querySelector("button[type=submit]")?.textContent };
return result;
"""

CANCEL = """
button(document.querySelector("dialog.rw-sheet[open]"), "Cancel").click();
await wait(200);
return { closed: !document.querySelector("dialog.rw-sheet[open]") };
"""

INTO_FOLDER = """
document.querySelector(".rw-session .rw-more-button").click();
await until(() => document.querySelector(".rw-menu"));
const items = [...document.querySelectorAll(".rw-menu button")].map(node => node.textContent);
button(document.querySelector(".rw-menu"), "Restore Into Folder…").click();
await until(() => document.querySelector("dialog.rw-sheet[open]"));
const sheet = document.querySelector("dialog.rw-sheet[open]");
const boxes = [...sheet.querySelectorAll(".rw-sheet-list input")];
// Leave out the first two pages.
for (const box of boxes.slice(0, 2)) { box.checked = false; box.dispatchEvent(new Event("change", { bubbles: true })); }
const name = sheet.querySelector(".rw-sheet-name");
name.value = "Trip";
name.dispatchEvent(new Event("input", { bubbles: true }));
const action = sheet.querySelector("button[type=submit]").textContent;
sheet.querySelector("button[type=submit]").click();
await wait(1500);
return { items, action, total: boxes.length };
"""

CHOOSE = """
const session = document.querySelector(".rw-session");
session.querySelector(".rw-toggle").click();
await until(() => document.querySelectorAll(".rw-card").length >= 3);
const cards = () => [...document.querySelectorAll(".rw-card")];
const click = (card, meta) => card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: meta }));
click(cards()[0], true);
await wait(100);
click(cards()[1], false);
await wait(100);
const bar = document.querySelector(".rw-selection");
return { chosen: root.dataset.rewindSelected, bar: !bar.hidden, count: bar.querySelector(".rw-selection-count").textContent,
  marked: cards().filter(card => card.hasAttribute("data-selected")).length };
"""

SAVE = """
button(document.querySelector(".rw-selection"), "Save as Session…").click();
await until(() => document.querySelector("dialog.rw-sheet[open]"));
const sheet = document.querySelector("dialog.rw-sheet[open]");
const name = sheet.querySelector(".rw-sheet-name");
name.value = "Keep these";
name.dispatchEvent(new Event("input", { bubbles: true }));
const action = sheet.querySelector("button[type=submit]").textContent;
sheet.querySelector("button[type=submit]").click();
await wait(1200);
const barHidden = document.querySelector(".rw-selection").hidden;
return { action, barHidden };
"""

RESTORE_ONE = """
const cards = () => [...document.querySelectorAll(".rw-card")];
cards()[3].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
await wait(100);
const title = cards()[3].querySelector(".rw-card-title").textContent;
button(document.querySelector(".rw-selection"), "Restore").click();
await wait(1500);
return { title };
"""

SHELF = """
button(document.querySelector(".rw-filters"), "Saved").click();
await wait(300);
const sessions = [...document.querySelectorAll(".rw-session")].map(node => node.querySelector(".rw-what").textContent + " · " + node.querySelector(".rw-meta").textContent);
return { sessions };
"""

FORGET = """
window.confirm = () => true;
document.querySelector(".rw-session .rw-more-button").click();
await until(() => document.querySelector(".rw-menu"));
button(document.querySelector(".rw-menu"), "Forget Saved Session").click();
await wait(800);
return { left: document.querySelectorAll(".rw-session").length };
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-rewind-sessions-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)

        def chrome(body, **args):
            result = run_script(lima.send, "chrome", CHROME.replace("BODY", body), [args])
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result)
            return result

        def content(body, **args):
            lima.send("Marionette:SetContext", {"value": "content"})
            result = lima.send("WebDriver:ExecuteAsyncScript", {"script": CONTENT.replace("BODY", body), "args": [args], "newSandbox": False})["value"]
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result)
            return result

        def navigate(url):
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": url})

        def screenshot(name):
            if not shots:
                return
            lima.send("Marionette:SetContext", {"value": "content"})
            data = lima.send("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
            Path(shots).mkdir(parents=True, exist_ok=True)
            (Path(shots) / f"{name}.png").write_bytes(base64.b64decode(data))

        def theme(value):
            lima.run('const done = arguments[arguments.length - 1];'
                     f'Services.prefs.setStringPref("lima.theme", {json.dumps(value)}); done(true);')

        failures = []

        def check(ok, message):
            if not ok:
                failures.append(message)

        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 860})
            chrome(SEED)
            navigate("about:lima?view=rewind")
            ready = content(WAIT_READY)
            check(ready.get("state") == "complete", f"timeline didn't load: {ready}")
            preview = content(PREVIEW)
            check(preview.get("mode") == "restore" and preview.get("pages") == 15,
                  f"a large session should preview first: {preview}")
            for value in ("light", "dark"):
                theme(value)
                content("await wait(300); return true;")
                screenshot(f"rewind-preview-{value}")
            content(CANCEL)
            into = content(INTO_FOLDER)
            check("Restore Into Folder…" in into.get("items", []) and "Save Session…" in into.get("items", []), f"session menu: {into}")
            check(into.get("action") == f"Restore {into.get('total', 0) - 2} Pages", f"sheet counts what's ticked: {into}")
            folder = chrome(FOLDERS, name="Trip")
            check(folder.get("found") and len(folder.get("tabs", [])) == into.get("total", 0) - 2 and not folder.get("loose"),
                  f"restore into folder: {folder}")
            check(folder.get("selected", "").startswith("about:lima"), f"restoring into a folder kept you where you were: {folder}")
            navigate("about:lima?view=rewind")
            content(WAIT_READY)
            chosen = content(CHOOSE)
            check(chosen.get("chosen") == "2" and chosen.get("bar") and chosen.get("marked") == 2 and chosen.get("count") == "2 pages chosen",
                  f"⌘-click chooses pages, then a click chooses too: {chosen}")
            for value in ("light", "dark"):
                theme(value)
                content("await wait(300); return true;")
                screenshot(f"rewind-chosen-{value}")
            saved = content(SAVE)
            check(saved.get("action") == "Save 2 Pages" and saved.get("barHidden"), f"save chosen pages: {saved}")
            one = content(RESTORE_ONE)
            shelf = content(SHELF)
            check(shelf.get("sessions") and shelf["sessions"][0].startswith("Keep these · ") and "2 pages" in shelf["sessions"][0], f"saved shelf: {shelf}")
            screenshot("rewind-saved-dark")
            retention = chrome(RETENTION)
            check(not retention.get("old") and len(retention.get("saved", [])) == 2, f"a week's retention keeps saved pages: {retention}")
            lima.quit()
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 860})
            navigate("about:lima?view=rewind")
            content(WAIT_READY)
            after = content(SHELF)
            check(after.get("sessions") and after["sessions"][0].startswith("Keep these"), f"saved session after a restart: {after}")
            forgot = content(FORGET)
            check(forgot.get("left") == 0, f"forget saved session: {forgot}")
            if failures:
                raise RuntimeError("\n".join(failures))
            print(json.dumps({"preview": preview, "intoFolder": into, "folder": folder, "chosen": chosen, "saved": saved, "restoredOne": one,
                              "shelf": shelf, "retention": retention, "afterRestart": after}, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-5000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
