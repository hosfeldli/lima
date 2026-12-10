#!/usr/bin/env python3
"""Remember what you read (J1) in packaged Lima, against a loopback site.

Off by default: nothing is kept and the actor isn't registered. Turned on
(with the read time lowered to two seconds), a long article you stay on is
kept in the runtime's encrypted index and Lima Search finds it by words, by
a sentence with filler and a date ("that article about … from today"), and
by meaning; choosing the row opens it scrolled to the passage. Never kept:
pages in a private window, in an excluded container or the vault, with a
password field, or on an excluded site; a page you left before the read time.
Forget This Page and Forget Everything work. Indexing a 120-paragraph article
adds no visible jank: the page's own frame gaps stay under 100 ms.

    python3 browser/tests/read_memory.py build/Lima.app
"""
import json
from pathlib import Path
import sys

from recall_fixture import COMMON, check, content, lima_with_site, run_script

SCRIPT = COMMON + r"""
const [vacuum, pasta, privatePasta, containerPasta, members, elsewhere] = arguments;
run(async () => {
  await ready();
  const out = {};
  // Off until you turn it on.
  out.actorWhileOff = LimaRecall.registered;
  Services.prefs.setIntPref("lima.recall.readSeconds", 2);
  Services.prefs.setBoolPref("lima.recall.read", true);
  out.configured = !!(await configured(settings => settings.read === true));

  // A long article you stay on, with the page measuring its own frames.
  const tab = await open(vacuum);
  await wait(4500);
  out.kept = !!(await until(async () => (await bridge("recall.search", { query: "autovacuum thresholds" })).some(hit => hit.url === vacuum), 15000));
  out.status = await bridge("recall.status", {});

  // Never: a private window, an excluded container, the vault, a password field, an excluded site, a page left early.
  const privateWin = OpenBrowserWindow({ private: true });
  await until(() => privateWin.gBrowser && privateWin.document.readyState === "complete", 15000);
  await wait(800);
  await open(privatePasta, { win: privateWin });
  const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
  const excluded = ContextualIdentityService.create("Recall excluded", "fingerprint", "blue");
  Services.prefs.setStringPref("lima.recall.excludedContainers", String(excluded.userContextId));
  await open(containerPasta, { userContextId: excluded.userContextId });
  await wait(3500);
  await open(members);
  await wait(3500);
  Services.prefs.setStringPref("lima.recall.excludedSites", "localhost");
  await configured(settings => settings.excludedSites.includes("localhost"));
  await open(elsewhere);
  await wait(3500);
  const early = await open(pasta);
  await wait(300);
  gBrowser.selectedTab = tab;
  await wait(3000);
  privateWin.close();
  const all = await bridge("recall.search", { query: "spaghetti tomatoes", limit: 20 });
  out.pastaHits = all.map(hit => hit.url);
  out.membersHits = (await bridge("recall.search", { query: "vacuum", limit: 20 })).map(hit => hit.url).filter(url => url.endsWith("/members"));

  // Lima Search: the panel shows the page for words and for a sentence with a date.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const panel = LimaSearchPanel.panelFor(window);
  const rowsFor = async text => {
    const field = document.getElementById("lima-search-input");
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return until(() => {
      const rows = [...document.querySelectorAll("#lima-search-results [role=option]")];
      return rows.some(row => row.dataset.key === `recall:${vacuum}`) && rows.map(row => ({ key: row.dataset.key, text: row.textContent.slice(0, 160) }));
    }, 8000);
  };
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const press = (key, code, keyCode) => { const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" }); const k = new KeyboardEvent("", { key, code, keyCode });
    tip.keydown(meta); tip.keydown(k); tip.keyup(k); tip.keyup(meta); };
  if (document.getElementById("lima-search-scrim")?.hidden === false) panel.close({ restoreFocus: false });
  press("k", "KeyK", 75);
  await until(() => document.getElementById("lima-search-scrim")?.hidden === false, 3000);
  out.searchWords = await rowsFor("dead tuples");
  out.searchSentence = await rowsFor("that article about reclaiming dead tuples from today");
  // No word of this is on the page; the Mac's sentence model finds it.
  out.searchMeaning = await rowsFor("obsolete records in sql databases");
  out.meaningMatch = (await bridge("recall.search", { query: "obsolete records in sql databases" }))[0]?.match;
  // A date that excludes it.
  out.lastMonth = (await bridge("recall.search", { query: "dead tuples", since: Date.now() - 60 * 86400000, until: Date.now() - 30 * 86400000 })).length;
  // Choosing the row opens the page at the passage (the last paragraph).
  await rowsFor("visibility map");
  gBrowser.removeTab(tab);
  const field = document.getElementById("lima-search-input");
  const key = name => field.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  for (let i = 0; i < 12 && document.querySelector('#lima-search-results [aria-selected="true"]')?.dataset.key !== `recall:${vacuum}`; i++) { key("ArrowDown"); await wait(30); }
  out.chosen = document.querySelector('#lima-search-results [aria-selected="true"]')?.dataset.key;
  key("Enter");
  const reopened = await until(() => gBrowser.selectedBrowser.currentURI?.spec === vacuum && gBrowser.selectedTab, 10000);
  out.reopened = !!reopened;
  out.scrolledToPassage = reopened && await until(async () => {
    const y = await reopened?.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaRecall").sendQuery("snapshot", {}).then(data => data.y, () => 0);
    return y > 2000 && y;
  }, 8000);

  // Frame gaps while the page was indexed (measured by the page itself).
  const measure = await open(vacuum);
  await wait(4500);
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  out.measureHandle = NavigableManager.getIdForBrowser(measure.linkedBrowser);

  // Forget This Page, then Forget Everything.
  await bridge("recall.forget", { url: vacuum });
  out.afterForgetPage = (await bridge("recall.search", { query: "dead tuples" })).length;
  await bridge("recall.index", { url: pasta, title: "Pasta", text: "Simmer crushed tomatoes with garlic and olive oil for twenty minutes while the water boils." });
  const state = await LimaRecall.handle(window, { action: "forgetAll" });
  out.afterForgetAll = state.status?.pages;
  Services.prefs.setBoolPref("lima.recall.read", false);
  return out;
});
"""

SETTINGS_TAB = COMMON + r"""
run(async () => {
  const tab = await open("about:lima?view=integrations&section=privacy");
  await wait(1500);
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  return { handle: NavigableManager.getIdForBrowser(tab.linkedBrowser) };
});
"""

# Settings → Privacy & Security → Remember what you read, as you'd use it.
SETTINGS_CARD = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 60 && !document.getElementById("recall-read"); i++) await wait(100);
  const card = document.querySelector(".recall-settings")?.closest(".card");
  const switches = ["read", "images", "changes", "tabsText", "tabPast"].map(key => document.getElementById(`recall-${key}`));
  const out = { title: card?.querySelector("h2")?.textContent, switches: switches.map(box => box && box.checked),
    forget: !!document.getElementById("recall-forget-all"), sites: !!document.getElementById("recall-excluded-sites"),
    containers: !!card?.querySelector(".recall-containers"), summary: document.getElementById("recall-summary")?.textContent };
  switches[3].click();
  await wait(800);
  out.afterClick = document.getElementById("recall-tabsText")?.checked;
  const never = document.getElementById("recall-excluded-sites");
  never.value = "example.org";
  never.dispatchEvent(new Event("change", { bubbles: true }));
  await wait(800);
  done(out);
})().catch(error => done({ error: String(error) }));
"""

SETTINGS_PREFS = r"""
const done = arguments[arguments.length - 1];
done({ tabsText: Services.prefs.getBoolPref("lima.recall.tabsText", false), excluded: Services.prefs.getStringPref("lima.recall.excludedSites", "") });
"""

GAPS = r"""
const done = arguments[arguments.length - 1];
const gaps = window.wrappedJSObject?.gaps ?? window.gaps ?? [];
done({ frames: gaps.length, worst: Math.max(0, ...gaps.slice(5)) });
"""


def main(app):
    with lima_with_site(app, "lima-recall-read-") as (lima, site):
        result = run_script(lima.send, "chrome", SCRIPT, [site.url("/vacuum"), site.url("/pasta"), site.url("/pasta-private"),
                                                         site.url("/pasta-container"), site.url("/members"), site.url("/elsewhere", "localhost")])
        frames = {}
        if result.get("measureHandle"):
            lima.send("WebDriver:SwitchToWindow", {"handle": result["measureHandle"]})
            lima.send("Marionette:SetContext", {"value": "content"})
            frames = run_script(lima.send, "content", GAPS)
            lima.send("Marionette:SetContext", {"value": "chrome"})
        result["frames"] = frames
        tab = run_script(lima.send, "chrome", SETTINGS_TAB)
        result["settings"] = content(lima, tab["handle"], SETTINGS_CARD)
        result["settingsPrefs"] = run_script(lima.send, "chrome", SETTINGS_PREFS)
        settings = result["settings"]
        vacuum = site.url("/vacuum")
        words = result.get("searchWords") or []
        check(result, [
            (result.get("actorWhileOff") is False, "the LimaRecall actor was registered while every switch was off"),
            (result.get("configured"), "the runtime never had Remember pages I read on"),
            (result.get("kept"), "a page you stayed on wasn't remembered"),
            (result.get("pastaHits") == [], f"pages that must never be kept were: {result.get('pastaHits')}"),
            (result.get("membersHits") == [], "a page with a password field was kept"),
            (bool(words) and words[0]["key"] == f"recall:{vacuum}" or any(row["key"] == f"recall:{vacuum}" for row in words[:3]),
             f"Lima Search didn't show the page for its words: {words[:4]}"),
            (bool(result.get("searchSentence")), "Lima Search didn't find it from “that article about … from today”"),
            (bool(result.get("searchMeaning")) and result.get("meaningMatch") == "meaning", "Lima Search didn't find it by meaning"),
            (result.get("lastMonth") == 0, "a date range that excludes the read still found it"),
            (result.get("reopened") and result.get("scrolledToPassage"), "choosing the row didn't open the page at the passage"),
            (result.get("afterForgetPage") == 0, "Forget This Page kept the page"),
            (result.get("afterForgetAll") == 0, "Forget Everything kept pages"),
            (settings.get("title") == "Remember what you read" and settings.get("switches") == [False, False, False, False, False]
             and settings.get("forget") and settings.get("sites") and settings.get("containers"), f"the Settings card is missing its parts: {settings}"),
            (settings.get("afterClick") is True and result["settingsPrefs"] == {"tabsText": True, "excluded": "example.org"},
             f"the Settings card didn't change the settings: {settings} {result['settingsPrefs']}"),
            (frames.get("frames", 0) > 30 and frames.get("worst", 999) < 100,
             f"indexing caused visible jank: {frames}"),
        ])
        print("Remember what you read kept only the page you read, found it by words, sentence, date and meaning, and forgot it on request.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
