#!/usr/bin/env python3
"""Live tab options on a real Zen live folder (round 7, "more live tab options").

A test live folder (a provider that serves items from the test, never the
network) checks the options in Settings → Organization → Advanced → Live
folders: how often live folders check, how many items show, new items light
up until opened, opened items dim, an item you've left unloads, checking
pauses while the Mac saves energy, and ⌘K → Refresh Live Folders.

  python3 browser/tests/live_tabs.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile
import time

from lima_fixture import Lima

CHROME = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const until = async (test, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(25)) { const value = test(); if (value) return value; } return test(); };
  await gZenWorkspaces.promiseInitialized;
  const { ZenLiveFoldersManager: manager } = ChromeUtils.importESModule("resource:///modules/zen/ZenLiveFoldersManager.sys.mjs");
  const { nsZenLiveFolderProvider } = ChromeUtils.importESModule("resource:///modules/zen/ZenLiveFolder.sys.mjs");
  const { nsRssLiveFolderProvider } = ChromeUtils.importESModule("resource:///modules/zen/RssLiveFolder.sys.mjs");
  const { LimaLiveTabs } = ChromeUtils.importESModule("resource://lima/LimaLiveTabs.sys.mjs");
  const { LimaSignal } = ChromeUtils.importESModule("resource://lima/LimaSignal.sys.mjs");
  const { LimaPower } = ChromeUtils.importESModule("resource://lima/LimaPower.sys.mjs");
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  await manager.stateRestored.promise;
  const result = {};
  const item = id => ({ id, url: `https://feed.example/${id}`, title: `Item ${id}` });
  class TestFeed extends nsZenLiveFolderProvider {
    static type = "lima-test";
    items = [];
    fetches = 0;
    async fetchItems() { this.fetches++; return this.items; }
    serialize() { return { state: this.state }; }
  }
  const folder = gZenFolders.createFolder([], { label: "Feed", isLiveFolder: true, collapsed: false });
  const feed = new TestFeed({ id: folder.id, manager, state: { interval: 30 * 60_000, lastFetched: Date.now(), options: {} } });
  manager.liveFolders.set(folder.id, feed);
  feed.start();
  const items = () => folder.tabs.filter(tab => tab.hasAttribute("zen-live-folder-item-id") && !tab.closing);
  const ids = () => items().map(tab => tab.getAttribute("zen-live-folder-item-id").split(":").pop());
  const tabOf = id => items().find(tab => tab.getAttribute("zen-live-folder-item-id").endsWith(`:${id}`));
  // Zen adds new items on its next turn; wait until the folder shows what it should.
  const fetch = async list => {
    feed.items = list.map(item);
    manager.onLiveFolderFetch(feed, feed.items);
    const limit = Services.prefs.getIntPref("lima.liveTabs.maxItems", 0);
    const expected = limit > 0 ? list.slice(0, limit) : list;
    await until(() => ids().sort().join() === [...expected].sort().join(), 3000);
    await wait(100);
  };

  // How often: the setting changes every live folder.
  Services.prefs.setIntPref("lima.liveTabs.intervalMinutes", 60);
  result.interval = feed.state.interval === 60 * 60_000 || feed.state.interval;

  // The first fill lights nothing; a new item glows until you open it.
  await fetch(["a", "b"]);
  result.firstFill = (ids().join() === "a,b" && !items().some(tab => tab.hasAttribute("lima-live-new"))) || ids();
  await fetch(["c", "a", "b"]);
  const c = tabOf("c");
  result.newGlows = (!!c?.hasAttribute("lima-live-new") && LimaSignal.of(c) === "glow" && !tabOf("a").hasAttribute("lima-live-new")) ||
    { ids: ids(), signal: c && LimaSignal.of(c) };
  Services.prefs.setBoolPref("lima.liveTabs.markNew", false);
  await fetch(["e", "c", "a", "b"]);
  result.markNewOff = !tabOf("e")?.hasAttribute("lima-live-new") || "e glowed";
  Services.prefs.clearUserPref("lima.liveTabs.markNew");

  // How many: at most the number chosen, in the feed's order.
  Services.prefs.setIntPref("lima.liveTabs.maxItems", 2);
  await wait(300);
  await fetch(["e", "c", "a", "b", "d"]);
  result.maxItems = ids().sort().join() === "c,e" || ids();
  Services.prefs.setIntPref("lima.liveTabs.maxItems", 0);
  await wait(300);
  await fetch(["e", "c", "a"]);

  // Opening an item marks it read; read items dim while the option is on.
  const home = gBrowser.selectedTab;
  gBrowser.selectedTab = tabOf("c");
  await wait(200);
  gBrowser.selectedTab = home;
  await until(() => !tabOf("c").selected);
  const label = tabOf("c").querySelector(".tab-label-container");
  // Zen's rows ease their opacity, so read it once the change has played.
  const dimmed = () => Number(getComputedStyle(label).opacity);
  await until(() => dimmed() < 1, 1500);
  result.read = (tabOf("c").hasAttribute("lima-live-read") && !tabOf("c").hasAttribute("lima-live-new") && LimaSignal.of(tabOf("c")) !== "glow") ||
    { read: tabOf("c").hasAttribute("lima-live-read"), signal: LimaSignal.of(tabOf("c")) };
  result.dim = (document.documentElement.hasAttribute("lima-live-dim-read") && dimmed() < 1) || dimmed();
  Services.prefs.setBoolPref("lima.liveTabs.dimRead", false);
  await until(() => dimmed() === 1, 1500);
  result.dimOff = (!document.documentElement.hasAttribute("lima-live-dim-read") && dimmed() === 1) || dimmed();
  Services.prefs.clearUserPref("lima.liveTabs.dimRead");

  // An item you've left unloads after the time chosen; one playing sound doesn't.
  const a = tabOf("a");
  gBrowser.selectedTab = a;
  await until(() => a.linkedPanel && !a.hasAttribute("pending"));
  gBrowser.selectedTab = home;
  await wait(100);
  Services.prefs.setIntPref("lima.liveTabs.unloadAfterMinutes", 5);
  const leftAt = Date.now() - 6 * 60_000;
  a.setAttribute("soundplaying", "true");
  result.unloadKeepsPlaying = !LimaLiveTabs.unloadIfLeft(window, a, { leftAt });
  a.removeAttribute("soundplaying");
  result.unloadSoon = !LimaLiveTabs.unloadIfLeft(window, a, { leftAt: Date.now() - 60_000 });
  result.unload = LimaLiveTabs.unloadIfLeft(window, a, { leftAt }) && (await until(() => !a.linkedPanel || a.hasAttribute("pending"))) ? true : "still loaded";
  Services.prefs.setIntPref("lima.liveTabs.unloadAfterMinutes", 0);
  result.unloadOff = !LimaLiveTabs.unloadIfLeft(window, tabOf("e"), { leftAt });

  // Saving energy pauses feeds' checks; they run again with power back.
  const rss = new nsRssLiveFolderProvider({ id: "lima-test-rss", manager, state: { url: "http://127.0.0.1:9/feed.xml", interval: 60_000, lastFetched: 0, options: {}, maxItems: 10, timeRange: 0 } });
  LimaPower.apply({ onBattery: true, lowPower: false, saving: true });
  let pausedError = null;
  try { await rss.fetchItems(); } catch (error) { pausedError = String(error.message); }
  result.pause = /pause/.test(pausedError ?? "") || pausedError;
  Services.prefs.setBoolPref("lima.liveTabs.pauseOnBattery", false);
  let ran = null;
  try { ran = await rss.fetchItems(); } catch (error) { ran = `threw ${error}`; }
  result.pauseOff = typeof ran === "string" && ran.startsWith("zen-live-folder") || ran;
  Services.prefs.clearUserPref("lima.liveTabs.pauseOnBattery");
  LimaPower.apply({ onBattery: false, lowPower: false, saving: false });

  // ⌘K → Refresh Live Folders checks every live folder now.
  const command = LimaCommands.get("refresh-live-folders");
  const fetchesBefore = feed.fetches;
  const answer = command && command.available({ win: window, isPrivate: false }) ? await command.run({ win: window }) : null;
  result.command = (answer?.notice?.startsWith("Checked ") && feed.fetches > fetchesBefore) || { answer, fetches: feed.fetches, fetchesBefore };

  manager.deleteFolder(folder.id);
  for (const pref of ["intervalMinutes", "maxItems", "unloadAfterMinutes"]) Services.prefs.clearUserPref(`lima.liveTabs.${pref}`);
  done(result);
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

# Settings → Organization → Advanced → Live folders: each control writes its preference.
SETTINGS = r"""
const [label, value] = arguments;
const control = [...document.querySelectorAll("select, input")].find(node => node.getAttribute("aria-label") === label
  || node.closest("label")?.textContent.trim().startsWith(label));
if (!control) return "missing";
if (control.type === "checkbox") control.checked = value; else control.value = String(value);
control.dispatchEvent(new Event("change", { bubbles: true }));
return true;
"""

PREF = r"""
const [name] = arguments;
const done = arguments[arguments.length - 1];
const type = Services.prefs.getPrefType(name);
done(type === Services.prefs.PREF_INT ? Services.prefs.getIntPref(name) : type === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : null);
"""


def main(app):
    failures = []

    def check(ok, label, detail=None):
        print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail)[:1500]}"), flush=True)
        if not ok:
            failures.append(label)

    with tempfile.TemporaryDirectory(prefix="lima-live-tabs-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(CHROME)
            if result.get("error"):
                check(False, "the live folder test ran", result)
            for name, label in [("interval", "how often live folders check"), ("firstFill", "a live folder's first items aren't new"),
                                ("newGlows", "a new item glows until opened"), ("markNewOff", "with Light Up off, nothing glows"),
                                ("maxItems", "at most the number of items chosen"), ("read", "opening an item marks it read"),
                                ("dim", "read items dim"), ("dimOff", "with Dim off, read items don't dim"),
                                ("unloadKeepsPlaying", "an item playing sound stays loaded"), ("unloadSoon", "an item isn't unloaded early"),
                                ("unload", "an item you've left unloads"), ("unloadOff", "with Never, nothing unloads"),
                                ("pause", "checking pauses while saving energy"), ("pauseOff", "with Pause off, checking runs"),
                                ("command", "⌘K → Refresh Live Folders")]:
                check(result.get(name) is True, label, result.get(name))

            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=organization"})
            time.sleep(1.5)
            run = lambda script, *args: lima.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})["value"]
            run('for (const node of document.querySelectorAll("details")) node.open = true; return true;')
            for label, value, pref in [("Check for new items every", 120, "lima.liveTabs.intervalMinutes"),
                                       ("Show in each live folder", 10, "lima.liveTabs.maxItems"),
                                       ("Light up new items until you open them", False, "lima.liveTabs.markNew"),
                                       ("Dim items you've opened", False, "lima.liveTabs.dimRead"),
                                       ("Unload an item you've left after", 15, "lima.liveTabs.unloadAfterMinutes"),
                                       ("Pause checking on battery or in Low Power Mode", False, "lima.liveTabs.pauseOnBattery")]:
                lima.send("Marionette:SetContext", {"value": "content"})
                set_ok = run(SETTINGS, label, value)
                time.sleep(0.5)
                lima.send("Marionette:SetContext", {"value": "chrome"})
                seen = lima.run_args(PREF, pref)
                check(set_ok is True and seen == value, f"Settings: {label} → {pref} = {value!r}", {"set": set_ok, "seen": seen})
        finally:
            lima.send("Marionette:SetContext", {"value": "chrome"})
            lima.shut_down()
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed: " + ", ".join(failures))
    print("Live tab options passed.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
