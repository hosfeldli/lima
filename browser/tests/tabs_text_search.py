#!/usr/bin/env python3
"""Search inside open tabs (J4) in packaged Lima, against a loopback site.

With the switch on, a page whose text arrives after it loads (a timetable
filled in by script) is found by a line only that later text has; Lima Search
shows the line under the tab, and choosing it switches to the tab, scrolls to
the line and selects it. LimaReadIndex.textFor gives the tab's live text and,
for an address nothing kept, nothing. A private window's tab is never
indexed. Turning the switch off lets every tab's text go.

    python3 browser/tests/tabs_text_search.py build/Lima.app
"""
from pathlib import Path
import sys

from recall_fixture import COMMON, check, content, lima_with_site, run_script

SCRIPT = COMMON + r"""
const [live, other, privateURL] = arguments;
run(async () => {
  await ready();
  const out = {};
  const { LimaReadIndex } = ChromeUtils.importESModule("resource://lima/LimaReadIndex.sys.mjs");
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  Services.prefs.setBoolPref("lima.recall.tabsText", true);
  out.registered = LimaRecall.registered;
  const liveTab = await open(live, { select: false });
  await open(other);
  // The timetable arrives 1.5 s after load; its text follows within 5 s.
  out.indexed = await until(() => LimaReadIndex.searchRows(window, "marmalade ferry").length, 15000);
  const privateWin = OpenBrowserWindow({ private: true });
  await until(() => privateWin.gBrowser && privateWin.document.readyState === "complete", 15000);
  await wait(800);
  await open(privateURL, { win: privateWin });
  await wait(3000);
  out.privateRows = LimaReadIndex.searchRows(privateWin, "timetable harbour").length;
  out.privateCount = LimaReadIndex.count();
  privateWin.close();

  // Lima Search: the line under the tab.
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" }), k = new KeyboardEvent("", { key: "k", code: "KeyK", keyCode: 75 });
  tip.keydown(meta); tip.keydown(k); tip.keyup(k); tip.keyup(meta);
  await until(() => document.getElementById("lima-search-scrim")?.hidden === false, 3000);
  const field = document.getElementById("lima-search-input");
  field.value = "marmalade ferry";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const key = `tabtext:${liveTab.linkedPanel}`;
  out.row = await until(() => [...document.querySelectorAll("#lima-search-results [role=option]")].find(row => row.dataset.key === key)?.textContent, 6000);
  const press = name => field.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  for (let i = 0; i < 12 && document.querySelector('#lima-search-results [aria-selected="true"]')?.dataset.key !== key; i++) { press("ArrowDown"); await wait(30); }
  press("Enter");
  out.switched = await until(() => gBrowser.selectedTab === liveTab, 5000);
  await wait(1800);
  out.handle = NavigableManager.getIdForBrowser(liveTab.linkedBrowser);

  // The API other features use.
  const page = await LimaReadIndex.textFor(liveTab);
  out.textFor = { source: page?.source, has: !!page?.text.includes("marmalade ferry") };
  out.textForAddress = await LimaReadIndex.textFor("https://example.com/never-read");
  out.countOn = LimaReadIndex.count();
  Services.prefs.setBoolPref("lima.recall.tabsText", false);
  await wait(300);
  out.countOff = LimaReadIndex.count();
  out.registeredOff = LimaRecall.registered;
  return out;
});
"""

SELECTION = r"""
const done = arguments[arguments.length - 1];
done({ selected: String(window.getSelection()), y: window.scrollY });
"""


def main(app):
    with lima_with_site(app, "lima-tabs-text-") as (lima, site):
        result = run_script(lima.send, "chrome", SCRIPT, [site.url("/live"), site.url("/pasta"), site.url("/second", "localhost")])
        result["page"] = content(lima, result["handle"], SELECTION) if result.get("handle") else {}
        page = result["page"]
        check(result, [
            (result.get("registered"), "the actor didn't start with the switch"),
            (result.get("indexed"), "text the page added after loading wasn't searchable"),
            (result.get("privateRows") == 0, "a private window's tab was searchable"),
            (bool(result.get("row")) and "marmalade ferry leaves pier nine" in result["row"], f"Lima Search didn't show the line under the tab: {result.get('row')}"),
            (result.get("switched"), "choosing the line didn't switch to the tab"),
            ("marmalade ferry leaves pier nine" in page.get("selected", "") and page.get("y", 0) > 300, f"the tab didn't scroll to and select the line: {page}"),
            (result.get("textFor") == {"source": "live", "has": True}, f"LimaReadIndex.textFor didn't give the tab's live text: {result.get('textFor')}"),
            (result.get("textForAddress") is None, "textFor gave text for an address nothing kept"),
            (result.get("countOn", 0) >= 2 and result.get("countOff") == 0, "turning the switch off kept tabs' text"),
            (result.get("registeredOff") is False, "the actor stayed registered with every switch off"),
        ])
        print("Search inside open tabs found a line added after load, jumped to it and let everything go when turned off.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
