#!/usr/bin/env python3
"""Snoozing a tab on a real sidebar: it closes now, isn't listed as closed in
Browsing Rewind, comes back as a temporary tab in the background (never
selected) with its history, and a snooze survives a restart.

  python3 browser/tests/tab_snooze.py build/Lima.app
"""
from pathlib import Path
import json
import sys
import tempfile

from lima_fixture import Lima

COMMON = r"""
const done = arguments[arguments.length - 1];
const { LimaSnooze } = ChromeUtils.importESModule("resource://lima/LimaSnooze.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const space = () => gZenWorkspaces.activeWorkspace;
const add = (url, title) => {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), createLazyBrowser: true,
    inBackground: true, lazyTabTitle: title });
  tab.setAttribute("zen-workspace-id", space());
  return tab;
};
const open = url => [...gBrowser.tabs].filter(tab => !tab.closing && tabURL(tab) === url);
const run = action => gZenWorkspaces.promiseInitialized.then(action).then(done, error => done({ error: String(error), stack: error.stack }));
"""

SNOOZE = COMMON + r"""
run(async () => {
  const here = gBrowser.selectedTab;
  const tab = add("https://example.com/lima-snooze/soon", "Read later");
  SessionStore.setTabState(tab, { entries: [{ url: "https://example.com/lima-snooze/first", title: "First", triggeringPrincipal_base64: "" },
    { url: "https://example.com/lima-snooze/soon", title: "Read later", triggeringPrincipal_base64: "" }], index: 2 });
  await wait(300);
  // The menu offers times; ⌘K offers the same choices.
  gBrowser.selectedTab = here;
  const menu = LimaSnooze.menu(window, () => [tab]);
  document.getElementById("mainPopupSet").append(menu);
  menu.menupopup.dispatchEvent(new Event("popupshowing"));
  const choices = [...menu.menupopup.children].map(node => node.getAttribute("label"));
  menu.remove();
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const commands = LimaCommands.list({ win: window, isPrivate: false }).map(command => command.id).filter(id => id.startsWith("snooze"));
  const result = await LimaSnooze.snooze(window, [tab], Date.now() + 2500);
  await wait(800);
  const closed = !open("https://example.com/lima-snooze/soon").length;
  const listed = (await LimaSnooze.list()).map(item => item.title);
  const rewind = await LimaBridge.request("browsing.list", { query: "lima-snooze", limit: 20 });
  const toast = document.getElementById("lima-action-notice")?.textContent ?? "";
  for (let i = 0; i < 40 && !open("https://example.com/lima-snooze/soon").length; i++) await wait(250);
  const [back] = open("https://example.com/lima-snooze/soon");
  const history = back ? JSON.parse(SessionStore.getTabState(back)).entries.map(entry => entry.url.split("/").at(-1)) : [];
  const woke = {
    back: !!back, notSelected: back ? !back.selected && gBrowser.selectedTab === here : false,
    temporary: back ? !back.pinned && !back.group && !back.hasAttribute("zen-essential") : false,
    history, toast: document.getElementById("lima-action-notice")?.textContent ?? "",
    listEmpty: !(await LimaSnooze.list()).length,
  };
  // One that sleeps past the restart.
  const later = add("https://example.com/lima-snooze/after-restart", "After restart");
  await wait(200);
  await LimaSnooze.snooze(window, [later], Date.now() + 86_400_000, { quiet: true });
  return { choices, commands, snoozed: result.snoozed, closed, listed, rewindListed: rewind.length, toast, woke };
});
"""

AFTER_RESTART = COMMON + r"""
run(async () => {
  // Its time passed while Lima was closed: it's back once Lima opens, in the
  // background, and nothing else is snoozed.
  let back;
  for (let i = 0; i < 40 && !(back = open("https://example.com/lima-snooze/after-restart")[0]); i++) await wait(250);
  return { back: !!back, notSelected: !!back && !back.selected, left: (await LimaSnooze.list()).length };
});
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-snooze-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        try:
            lima.start()
            first = lima.run(SNOOZE)
            woke = first.get("woke", {})
            problems = []
            if len(first.get("choices", [])) < 2 or "Tomorrow" not in first.get("choices", []):
                problems.append("menu choices")
            if not {"snooze-tomorrow", "snooze-week"} <= set(first.get("commands", [])):
                problems.append("⌘K commands")
            if first.get("snoozed") != 1 or not first.get("closed") or first.get("listed") != ["Read later"]:
                problems.append("snooze closes the tab and lists it")
            if first.get("rewindListed") != 0:
                problems.append("a snoozed tab isn't a closed tab in Rewind")
            if "Snoozed until" not in first.get("toast", ""):
                problems.append("toast")
            if not (woke.get("back") and woke.get("notSelected") and woke.get("temporary") and woke.get("listEmpty")):
                problems.append("wakes in the background as a temporary tab")
            if woke.get("history") != ["first", "soon"]:
                problems.append("history comes back")
            if "Back from snooze" not in woke.get("toast", ""):
                problems.append("wake toast")
            if problems:
                raise RuntimeError(f"{problems}: {json.dumps(first, indent=2)}")
            lima.quit()
            # Kept on disk across the restart; move its time into the past.
            saved_path = root / "profile" / "lima-snoozed.json"
            saved = json.loads(saved_path.read_text())
            if [item["title"] for item in saved] != ["After restart"]:
                raise RuntimeError(f"Snoozed tabs weren't kept: {saved}")
            saved[0]["until"] = 1000
            saved_path.write_text(json.dumps(saved))
            lima.start()
            second = lima.run(AFTER_RESTART)
            if not second.get("back") or not second.get("notSelected") or second.get("left") != 0:
                raise RuntimeError(f"Snooze after restart failed: {second}")
            print(json.dumps({"snooze": first, "restart": second}, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
