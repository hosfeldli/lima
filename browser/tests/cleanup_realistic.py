#!/usr/bin/env python3
"""The broom on a realistic window, as you'd use it: about 40 tabs with
shared links, copies, blank new tabs, sign-in pages, a folder, a group you
made and loaded pages that keep state. One click on the broom must close the
copies and blank tabs, gather the rest into well-named groups, report it in
one toast, and its Undo must put back exactly what was there.

  python3 browser/tests/cleanup_realistic.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script
from perf_budgets import CALIBRATE, CHROME_REFERENCE_CALIBRATION_MS


class Page(BaseHTTPRequestHandler):
    """A page that keeps session storage, rewrites its history state and
    listens for beforeunload, as many real sites do without unsaved work."""
    def do_GET(self):
        body = ("<!doctype html><title>Pull request #412 · lima/browser</title><p>PR</p><script>"
                "sessionStorage.setItem('seen', String(Math.random())); history.replaceState({ n: Math.random() }, '');"
                "addEventListener('beforeunload', () => {});</script>")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *_):
        pass


SCENARIO = r"""
const done = arguments[arguments.length - 1];
const LOCAL = arguments[0];
const SCALE = arguments[1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  for (let i = 0; i < 80 && !document.querySelector(".lima-tabs-bar-clean"); i++) await new Promise(r => setTimeout(r, 100));
  const { markArranged, LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const space = gZenWorkspaces.activeWorkspace;
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const lazy = (url, title, minutes = 20) => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true, lazyTabTitle: title, skipAnimation: true });
    tab.setAttribute("zen-workspace-id", space);
    gBrowser._setTabLabel(tab, title, { _zenChangeLabelFlag: true });
    tab.updateLastAccessed(Date.now() - minutes * 60_000);
    return tab;
  };
  const loading = [];
  const loaded = (url, minutes) => {
    const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: true, skipAnimation: true });
    tab.setAttribute("zen-workspace-id", space);
    tab.updateLastAccessed(Date.now() - minutes * 60_000);
    loading.push(tab);
    return tab;
  };
  const blank = () => {
    const tab = gBrowser.addTab("about:newtab", { triggeringPrincipal: principal, inBackground: true, skipAnimation: true });
    tab.setAttribute("zen-workspace-id", space);
    return tab;
  };
  // Kept: a pinned page and a folder.
  gBrowser.pinTab(lazy("https://mail.google.com/mail/u/0/#inbox", "Inbox (3) - Gmail"));
  gZenFolders.createFolder([lazy("https://www.economist.com/briefing/x", "The future of browsers | The Economist"),
    lazy("https://github.com/lima/browser/issues", "Issues · lima/browser")], { label: "Reading", workspaceId: space });
  // A group you made, and a tab you put in place by hand.
  const trip = [lazy("https://www.airbnb.com/rooms/123", "Cabin in Big Sur - Airbnb"), lazy("https://www.booking.com/hotel/x.html", "Hotel X, Monterey")];
  gBrowser.addTabGroup(trip, { label: "Trip", color: "blue", insertBefore: trip[0] });
  markArranged([lazy("https://www.cnn.com/2026/12/01/tech", "Tech news - CNN")]);
  // Loaded pages with state, one a copy of the other.
  loaded(`${LOCAL}/pull/412`, 30);
  loaded(`${LOCAL}/pull/412?utm_source=slack`, 10);
  for (const [url, title, minutes] of [
    ["https://github.com/lima/browser", "lima/browser: A Mac browser"],
    ["https://github.com/lima/browser/issues", "Issues · lima/browser"],
    ["https://github.com/mozilla/gecko-dev/blob/main/README.md", "gecko-dev/README.md at main · mozilla/gecko-dev"],
    ["https://stackoverflow.com/questions/12345/center-a-div", "css - How to center a div - Stack Overflow"],
    ["https://developer.mozilla.org/en-US/docs/Web/CSS/flex", "flex - CSS | MDN", 40],
    ["https://developer.mozilla.org/en-US/docs/Web/CSS/flex", "flex - CSS | MDN", 5],
    ["https://docs.python.org/3/library/asyncio.html", "asyncio — Python 3.13 documentation"],
    ["https://www.nytimes.com/2026/12/01/technology/browsers.html", "The Browser Is Back - The New York Times", 50],
    ["https://www.nytimes.com/2026/12/01/technology/browsers.html?smid=nytcore-ios-share", "The Browser Is Back - The New York Times", 3],
    ["https://www.theverge.com/2026/12/1/browser-war", "The new browser war | The Verge"],
    ["https://www.bbc.com/news/technology-1", "Browsers are back - BBC News"],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "Never Gonna Give You Up - YouTube", 30],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=AbCdEf", "Never Gonna Give You Up - YouTube", 2],
    ["https://www.youtube.com/watch?v=xyz123", "How browsers work - YouTube"],
    ["https://www.amazon.com/dp/B0CHX1W1XY/ref=sr_1_1?crid=2&qid=17", "Amazon.com: Apple AirPods Pro", 45],
    ["https://www.amazon.com/dp/B0CHX1W1XY", "Amazon.com: Apple AirPods Pro", 4],
    ["https://www.bestbuy.com/site/airpods/123.p", "AirPods Pro - Best Buy"],
    ["https://www.etsy.com/listing/9/mug", "Handmade mug - Etsy"],
    ["https://en.wikipedia.org/wiki/Web_browser", "Web browser - Wikipedia"],
    ["https://en.wikipedia.org/wiki/Gecko_(software)", "Gecko (software) - Wikipedia"],
    ["https://www.reddit.com/r/MacOS/comments/1/", "Best browser? : r/MacOS"],
    ["https://accounts.google.com/v3/signin/identifier", "Sign in - Google Accounts", 5],
    ["https://calendar.google.com/calendar/u/0/r", "Google Calendar - Week of December 1"],
    ["https://www.figma.com/design/abc/Lima-Sidebar", "Lima Sidebar – Figma"],
    ["https://smittenkitchen.com/2026/11/soup/", "Soup | smitten kitchen"],
    ["https://smittenkitchen.com/2026/10/bread/", "Bread | smitten kitchen"],
    ["https://blog.someone.dev/posts/why", "Why I switched browsers"],
    ["https://www.apple.com/macbook-pro/", "MacBook Pro - Apple"],
  ]) lazy(url, title, minutes);
  blank(); blank(); blank();
  const here = lazy("https://en.wikipedia.org/wiki/Browser_wars", "Browser wars - Wikipedia", 0);
  gBrowser.selectedTab = here;
  // Loaded pages settle, so what they keep is real.
  // On a busy Mac a load may not have started yet, so wait for each page's address too.
  for (let i = 0; i < 300 && ([...gBrowser.tabs].some(tab => tab.hasAttribute("busy")) ||
    loading.some(tab => tabURL(tab) === "about:blank" || tab.label !== "Pull request #412 \u00b7 lima/browser")); i++) await wait(100);
  await wait(800);

  const rows = () => [...gBrowser.tabs].filter(tab => !tab.closing && tab.getAttribute("zen-workspace-id") === space &&
    !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab"));
  const snap = () => rows().map(tab => ({ url: tabURL(tab), label: tab.label, group: tab.group?.label ?? null,
    folder: !!tab.group?.isZenFolder, collapsed: tab.group ? !!tab.group.collapsed : null, pinned: tab.pinned, selected: tab.selected }));
  const before = snap();
  const count = before.length;

  // One click, after the pointer reaches the broom (which gets the Mac's
  // language model ready).
  document.querySelector(".lima-tabs-bar-clean").dispatchEvent(new PointerEvent("pointerenter"));
  await wait(600);
  const started = performance.now();
  document.querySelector(".lima-tabs-bar-clean").click();
  let toast;
  while (performance.now() - started < 1500 * SCALE + 2000 &&
    !(toast = document.querySelector("#lima-action-notice .lima-toast-undo")?.closest(".lima-toast"))) await wait(10);
  const elapsed = Math.round(performance.now() - started);
  await wait(500);
  const after = snap();
  const groupOf = url => after.filter(row => row.url === url).map(row => row.group);
  const groups = {};
  for (const row of after) if (row.group && !row.folder) (groups[row.group] ??= []).push(row.url.replace(LOCAL, "local"));
  const result = {
    count, elapsed,
    toast: toast?.querySelector(".lima-toast-copy")?.textContent ?? null,
    closed: count - after.length,
    groups,
    collapsed: Object.fromEntries([...new Set(after.filter(row => row.group && !row.folder).map(row => row.group))]
      .map(label => [label, after.find(row => row.group === label).collapsed])),
    copies: Object.fromEntries(["https://developer.mozilla.org/en-US/docs/Web/CSS/flex", "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.nytimes.com/2026/12/01/technology/browsers.html", "https://www.amazon.com/dp/B0CHX1W1XY", `${LOCAL}/pull/412`,
      "https://github.com/lima/browser/issues"]
      .map(url => [url.replace(LOCAL, "local"), after.filter(row => row.url.split(/[?&]utm_|[?&]smid|&si=|\/ref=/)[0] === url).map(row => `${row.folder ? "folder:" : ""}${row.group ?? "loose"}`)])),
    blank: after.filter(row => row.url === "about:newtab").length,
    loose: after.filter(row => !row.group && !row.pinned && /^https?:/.test(row.url)).map(row => row.url),
    trip: groupOf("https://www.airbnb.com/rooms/123")[0],
    here: after.find(row => row.selected)?.url,
  };

  // Undo, from the toast.
  toast?.querySelector(".lima-toast-undo")?.click();
  for (let i = 0; i < 100 && rows().length < count; i++) await wait(50);
  await wait(800);
  const back = snap();
  result.undo = JSON.stringify(back) === JSON.stringify(before) ||
    { missing: before.filter(row => !back.some(item => JSON.stringify(item) === JSON.stringify(row))), extra: back.filter(row => !before.some(item => JSON.stringify(item) === JSON.stringify(row))),
      order: back.map(row => row.url).join() === before.map(row => row.url).join() };
  result.undoToast = document.querySelector("#lima-action-notice .lima-toast-copy")?.textContent ?? null;
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

def check(result, scale=1.0):
    problems = []
    if result.get("error"):
        return [result["error"]]
    groups = result["groups"]
    expected = {
        "Development": {"local/pull/412?utm_source=slack", "https://github.com/lima/browser", "https://github.com/mozilla/gecko-dev/blob/main/README.md",
                        "https://stackoverflow.com/questions/12345/center-a-div", "https://developer.mozilla.org/en-US/docs/Web/CSS/flex",
                        "https://docs.python.org/3/library/asyncio.html"},
        "News": {"https://www.nytimes.com/2026/12/01/technology/browsers.html?smid=nytcore-ios-share", "https://www.theverge.com/2026/12/1/browser-war",
                 "https://www.bbc.com/news/technology-1"},
        "YouTube": {"https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=AbCdEf", "https://www.youtube.com/watch?v=xyz123"},
        "Shopping": {"https://www.amazon.com/dp/B0CHX1W1XY", "https://www.bestbuy.com/site/airpods/123.p", "https://www.etsy.com/listing/9/mug"},
        "Wikipedia": {"https://en.wikipedia.org/wiki/Web_browser", "https://en.wikipedia.org/wiki/Gecko_(software)", "https://en.wikipedia.org/wiki/Browser_wars"},
        "Work": {"https://calendar.google.com/calendar/u/0/r", "https://www.figma.com/design/abc/Lima-Sidebar"},
        "Smitten Kitchen": {"https://smittenkitchen.com/2026/11/soup/", "https://smittenkitchen.com/2026/10/bread/"},
        "Trip": {"https://www.airbnb.com/rooms/123", "https://www.booking.com/hotel/x.html"},
    }
    actual = {label: set(urls) for label, urls in groups.items()}
    # Every group the site and category rules make is there. Tabs those rules
    # leave loose join the group they're most like or gather by meaning
    # (shared words, and the Mac's language model when it answers in time).
    loose_before = {"https://www.reddit.com/r/MacOS/comments/1/", "https://blog.someone.dev/posts/why", "https://www.apple.com/macbook-pro/",
                    "https://accounts.google.com/v3/signin/identifier"}
    joined = set()
    for label, urls in expected.items():
        extra = actual.get(label, set()) - urls
        if not urls <= actual.get(label, set()) or not extra <= loose_before:
            problems.append(f"group {label}: {sorted(actual.get(label, set()))}")
        joined |= extra
    for label, urls in actual.items():
        if label not in expected:
            if not urls <= loose_before or len(urls) < 2:
                problems.append(f"new group {label}: {sorted(urls)}")
            joined |= urls
    result["joined"] = sorted(joined)
    # Each copy closes, and the one you used last (or the one you kept) stays.
    for url, where in result["copies"].items():
        if len(where) != 1:
            problems.append(f"copies of {url}: {where}")
    if result["copies"].get("https://github.com/lima/browser/issues") != ["folder:Reading"]:
        problems.append(f"the loose copy of a folder's page stayed: {result['copies']}")
    if result["blank"]:
        problems.append(f"{result['blank']} blank tabs stayed")
    if result["closed"] != 9:
        problems.append(f"closed {result['closed']} tabs, expected 9 (6 copies, 3 blank)")
    # What stays loose: the tab you arranged by hand, and at most the sign-in
    # page. Before Lima grouped by meaning, five stayed loose.
    loose = set(result["loose"])
    arranged = "https://www.cnn.com/2026/12/01/tech"
    if arranged not in loose or not loose <= {arranged, "https://accounts.google.com/v3/signin/identifier"}:
        problems.append(f"loose: {result['loose']}")
    if loose | joined != {arranged} | loose_before:
        problems.append(f"a formerly loose tab went missing: loose {sorted(loose)}, joined {sorted(joined)}")
    collapsed = result["collapsed"]
    if collapsed.get("Wikipedia") is not False or collapsed.get("Trip") is not False or not all(
            value for label, value in collapsed.items() if label not in ("Wikipedia", "Trip")):
        problems.append(f"only the group with the tab you're on stays open: {collapsed}")
    if result["here"] != "https://en.wikipedia.org/wiki/Browser_wars":
        problems.append(f"the selected tab changed: {result['here']}")
    grouped = sum(len(urls) for label, urls in actual.items() if label != "Trip")
    made = len(actual) - 1
    if result["toast"] != f"{grouped} tabs in {made} groups9 tabs closed":
        problems.append(f"toast: {result['toast']!r}")
    # 1.5 s on the reference Mac, scaled like perf_budgets.py on a slower or busier one.
    if result["elapsed"] > 1500 * scale:
        problems.append(f"the toast took {result['elapsed']} ms (budget {round(1500 * scale)} ms)")
    if result["undo"] is not True:
        problems.append(f"undo: {json.dumps(result['undo'], indent=1)}")
    if result["undoToast"] != "9 tabs back":
        problems.append(f"undo toast: {result['undoToast']!r}")
    return problems


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-cleanup-realistic-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 900})
            scale = max(1.0, run_script(lima.send, "chrome", "const done = arguments[arguments.length - 1]; done((() => {" + CALIBRATE + "})());", [])
                        / CHROME_REFERENCE_CALIBRATION_MS)
            result = run_script(lima.send, "chrome", SCENARIO, [f"http://127.0.0.1:{server.server_port}", scale])
            problems = check(result, scale)
            if problems:
                raise RuntimeError("\n".join(problems))
            print(f"The broom tidied {result['count']} tabs in {result['elapsed']} ms: {result['toast']!r}; Undo put every tab back.")
            print(f"Loose afterwards: {len(result['loose'])} (5 before grouping by meaning): {result['loose']}; joined by meaning: {result['joined']}")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
