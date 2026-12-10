#!/usr/bin/env python3
"""Scrub through a tab's past (J2) in packaged Lima.

With "Keep a past for each tab" on, a long page with a form gets snapshots as
it loads and after each long scroll, each with a picture, the scroll and the
form's contents. Choosing an earlier snapshot of the same page puts its
scroll and form back; after you've gone on to another page, it goes back in
the tab's history and puts back the snapshot's form, not what Firefox kept
when you left. The scrubber opens from Back held down (without going Back),
lists the snapshots with pictures, and the tab's menu offers it. A closed
tab's last snapshots stay with Browsing Rewind's page, and the scrubber
offers them for that address. A private window's tab gets none.

    python3 browser/tests/tab_past.py build/Lima.app
"""
from pathlib import Path
import sys

from recall_fixture import COMMON, check, content, lima_with_site, run_script

OPEN = COMMON + r"""
const [form] = arguments;
run(async () => {
  await ready();
  Services.prefs.setBoolPref("lima.recall.tabPast", true);
  const settled = await configured(settings => settings.tabPast === true);
  const tab = await open(form);
  await wait(2500);
  const { LimaTabPast } = ChromeUtils.importESModule("resource://lima/LimaTabPast.sys.mjs");
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  return { configured: !!settled, handle: NavigableManager.getIdForBrowser(tab.linkedBrowser), stops: LimaTabPast.stops(tab).length };
});
"""

TYPE = r"""
const [name, notes, y] = arguments;
const done = arguments[arguments.length - 1];
document.getElementById("name").value = name;
document.getElementById("notes").value = notes;
window.scrollTo(0, y);
setTimeout(() => done({ y: window.scrollY }), 1800);
"""

STATE = r"""
const done = arguments[arguments.length - 1];
done({ url: location.pathname, y: Math.round(window.scrollY), name: document.getElementById("name")?.value ?? null });
"""

SCRUB = COMMON + r"""
const [form, second] = arguments;
run(async () => {
  const { LimaTabPast } = ChromeUtils.importESModule("resource://lima/LimaTabPast.sys.mjs");
  const tab = gBrowser.selectedTab;
  const out = {};
  const stops = LimaTabPast.stops(tab);
  out.stops = stops.map(stop => ({ kind: stop.kind, y: Math.round(stop.y), form: stop.form, thumb: !!stop.thumb, url: stop.url.replace(/^.*\/\/[^/]+/, "") }));
  const ada = stops.find(stop => Math.abs(stop.y - 3000) < 60);
  out.here = ada ? await LimaTabPast.restore(window, tab, ada) : null;
  await wait(1200);
  out.adaId = ada?.id;
  return out;
});
"""

AWAY = COMMON + r"""
const [form, second] = arguments;
run(async () => {
  const tab = gBrowser.selectedTab;
  tab.linkedBrowser.loadURI(Services.io.newURI(second), { triggeringPrincipal: system });
  await until(() => tab.linkedBrowser.currentURI?.spec === second && !tab.linkedBrowser.webProgress?.isLoadingDocument, 15000);
  await wait(2500);
  return { at: tab.linkedBrowser.currentURI.spec };
});
"""

BACK = COMMON + r"""
const [form, second, adaId] = arguments;
run(async () => {
  const { LimaTabPast } = ChromeUtils.importESModule("resource://lima/LimaTabPast.sys.mjs");
  const tab = gBrowser.selectedTab;
  const out = {};
  // Back held down opens the scrubber, and doesn't go Back.
  const button = document.getElementById("back-button");
  const before = tab.linkedBrowser.currentURI.spec;
  button.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
  const panel = await until(() => document.getElementById("lima-tabpast-panel")?.state === "open" && document.getElementById("lima-tabpast-panel"), 3000);
  button.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
  button.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true }));
  await wait(600);
  out.longPress = !!panel;
  out.stayed = tab.linkedBrowser.currentURI.spec === before;
  out.panel = panel ? { stops: panel.querySelectorAll(".tp-stop").length, pictures: panel.querySelectorAll(".tp-stop img").length,
    slider: !!panel.querySelector(".tp-slider"), sub: panel.querySelector(".tp-sub")?.textContent } : null;
  panel?.hidePopup();
  // The tab's menu offers it.
  const menu = document.getElementById("tabContextMenu");
  TabContextMenu.contextTab = tab;
  menu.dispatchEvent(new Event("popupshowing"));
  out.menuItem = document.getElementById("lima-tabctx-past")?.hidden === false;
  // Back to Ada's snapshot, from the next page.
  const ada = LimaTabPast.stops(tab).find(stop => stop.id === adaId);
  out.away = ada ? await LimaTabPast.restore(window, tab, ada) : null;
  await until(() => tab.linkedBrowser.currentURI?.spec === form && !tab.linkedBrowser.webProgress?.isLoadingDocument, 10000);
  await wait(2500);
  const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
  out.handle = NavigableManager.getIdForBrowser(tab.linkedBrowser);
  return out;
});
"""

CLOSE = COMMON + r"""
const [form] = arguments;
run(async () => {
  const { LimaTabPast } = ChromeUtils.importESModule("resource://lima/LimaTabPast.sys.mjs");
  const out = {};
  gBrowser.removeTab(gBrowser.selectedTab);
  out.kept = !!(await until(() => bridge("recall.past.get", { url: form }), 5000));
  Services.prefs.setBoolPref("lima.recall.tabPast", false);
  await wait(200);
  Services.prefs.setBoolPref("lima.recall.tabPast", true);
  const again = await open(form);
  await wait(300);
  const panel = await LimaTabPast.open(window, again);
  await until(() => panel?.state === "open", 3000);
  out.earlier = panel?.querySelector(".tp-sub")?.textContent;
  out.earlierStops = panel?.querySelectorAll(".tp-stop").length;
  panel?.hidePopup();
  // A private window's tab gets no snapshots.
  const privateWin = OpenBrowserWindow({ private: true });
  await until(() => privateWin.gBrowser && privateWin.document.readyState === "complete", 15000);
  await wait(800);
  const privateTab = await open(form + "?private", { win: privateWin });
  await wait(3000);
  out.privateStops = LimaTabPast.stops(privateTab).length;
  privateWin.close();
  return out;
});
"""


def main(app):
    with lima_with_site(app, "lima-tab-past-") as (lima, site):
        form, second = site.url("/form"), site.url("/second")
        opened = run_script(lima.send, "chrome", OPEN, [form])
        handle = opened["handle"]
        content(lima, handle, TYPE, ["Ada", "Tide tables", 3000])
        content(lima, handle, TYPE, ["Grace", "Moons", 300])
        scrub = run_script(lima.send, "chrome", SCRUB, [form, second])
        here = content(lima, handle, STATE)
        # Something else typed before leaving: Firefox would put this back.
        content(lima, handle, TYPE, ["Zed", "Sea", 600])
        run_script(lima.send, "chrome", AWAY, [form, second])
        back = run_script(lima.send, "chrome", BACK, [form, second, scrub.get("adaId")])
        returned = content(lima, back["handle"], STATE) if back.get("handle") else {}
        closed = run_script(lima.send, "chrome", CLOSE, [form])
        result = {"opened": opened, "scrub": scrub, "here": here, "back": back, "returned": returned, "closed": closed}
        stops = scrub.get("stops", [])
        check(result, [
            (opened.get("configured") and opened.get("stops", 0) >= 1, f"no snapshot when the page loaded: {opened}"),
            (len(stops) >= 3 and any(stop["form"] and abs(stop["y"] - 3000) < 60 for stop in stops), f"no snapshot after the long scroll with the form: {stops}"),
            (any(stop["thumb"] for stop in stops), "no snapshot has a picture"),
            (scrub.get("here") == "here" and abs(here.get("y", 0) - 3000) < 60 and here.get("name") == "Ada",
             f"choosing an earlier snapshot of this page didn't put back its scroll and form: {here}"),
            (back.get("longPress") and back.get("stayed"), "holding Back didn't open the scrubber, or went Back"),
            (back.get("panel") and back["panel"]["stops"] >= 3 and back["panel"]["pictures"] >= 1 and back["panel"]["slider"], f"the scrubber is missing snapshots: {back.get('panel')}"),
            (back.get("menuItem"), "the tab's menu doesn't offer the scrubber"),
            (back.get("away") == "history" and returned.get("url") == "/form" and abs(returned.get("y", 0) - 3000) < 60 and returned.get("name") == "Ada",
             f"going back to the snapshot from the next page didn't restore it: {back.get('away')} {returned}"),
            (closed.get("kept"), "a closed tab's snapshots weren't kept with Browsing Rewind"),
            ("from before you closed it" in (closed.get("earlier") or "") and closed.get("earlierStops", 0) >= 3, f"the scrubber didn't offer the closed tab's past: {closed}"),
            (closed.get("privateStops") == 0, "a private window's tab got snapshots"),
        ])
        print("A tab's past kept snapshots with scroll, form and pictures, scrubbed from Back or the tab menu, and restored them exactly.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
