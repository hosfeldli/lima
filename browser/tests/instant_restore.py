#!/usr/bin/env python3
"""Instant restore in packaged Lima (roadmap G8).

A local site serves an article (a linked style sheet, an inline one, an
image and a script). With Settings → Browsing → Instant Restore on:

  - unloading its tab keeps an encrypted still copy (no scripts, styles and
    the image inlined, nothing it would fetch), and the server is then made
    slow (1.5 s per page);
  - going back to the tab shows the copy at once in a cover while the page
    loads, and the cover fades away once the page has loaded. Time to first
    visual: the cover's paint versus the page's own load (the "before");
  - closing the tab deletes its copy;
  - no copy is kept for a private window, a sign-in page, a container
    excluded in Remember what you read or a throwaway container, or with
    the setting off (the default); an ordinary container's page is kept.

  python3 browser/tests/instant_restore.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima

SLOW = {"ms": 0}
PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360f8cfc0f01f0005fe02fea72d8d1c0000000049454e44ae426082")
ARTICLE = """<!doctype html><html><head><title>Field notes</title>
<link rel="stylesheet" href="/site.css"><style>h1 { letter-spacing: 1px; }</style></head>
<body><h1>Field notes</h1><img src="/dot.png" width="40" height="40" alt="dot">
<p class="lede">The marsh was quiet at dawn.</p><script>document.body.dataset.ran = "yes"</script>
""" + "<p>Paragraph of the article.</p>" * 80 + "</body></html>"


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/site.css":
            body, kind = b".lede { color: rgb(10, 120, 40); font-size: 22px; } body { background: url(/bg.png); }", "text/css"
        elif path.endswith(".png"):
            body, kind = PNG, "image/png"
        else:
            time.sleep(SLOW["ms"] / 1000)
            body, kind = ARTICLE.encode(), "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const { LimaInstantRestore } = ChromeUtils.importESModule("resource://lima/LimaInstantRestore.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
function loaded(win, browser) {
  return new Promise(resolve => {
    const listener = { onStateChange(b, progress, _r, flags) {
      if (b === browser && progress.isTopLevel && flags & Ci.nsIWebProgressListener.STATE_STOP && flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW) {
        win.gBrowser.removeTabsProgressListener(listener); resolve(Date.now()); } } };
    win.gBrowser.addTabsProgressListener(listener);
    win.setTimeout(() => resolve(null), 20000);
  });
}
async function openIn(win, url, userContextId = 0) {
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: principal, userContextId });
  win.gBrowser.selectedTab = tab;
  await loaded(win, tab.linkedBrowser);
  await wait(300);
  return tab;
}
async function unload(win, tab) {
  const before = LimaInstantRestore.status().captured;
  win.gBrowser.selectedTab = win.gBrowser.tabs.find(t => t !== tab && !t.hidden) ?? win.gBrowser.addTab("about:blank", { triggeringPrincipal: principal });
  await wait(200);
  win.gBrowser.discardBrowser(tab);
  for (let i = 0; i < 60 && !tab.hasAttribute("pending"); i++) await wait(50);
  await wait(400);
  return { pending: tab.hasAttribute("pending"), captured: LimaInstantRestore.status().captured - before,
           key: SessionStore.getCustomTabValue(tab, "lima-snapshot") || "" };
}
(async () => { for (let i = 0; i < 200 && !window.limaAttached; i++) await wait(50); BODY })()
  .then(done, error => done({ error: String(error), stack: error.stack }));
"""

CAPTURE = r"""
Services.prefs.setBoolPref("lima.tabs.instantRestore", true);
const tab = await openIn(window, args.url);
const unloaded = await unload(window, tab);
const snapshot = unloaded.key ? await LimaBridge.request("snapshots.get", { key: unloaded.key }) : null;
window.limaTestTab = tab;
return { ...unloaded, html: snapshot?.html ?? "", url: snapshot?.url ?? "" };
"""

RESTORE = r"""
const tab = window.limaTestTab;
const started = Date.now();
const real = loaded(window, tab.linkedBrowser);
gBrowser.selectedTab = tab;
let coverSeen = null, coverURI = "";
for (let i = 0; i < 100 && !coverSeen; i++) {
  const cover = tab.linkedBrowser.parentNode?.querySelector(".lima-restore-cover");
  if (cover) coverSeen = Date.now() - started;
  else await wait(10);
}
// The cover's first paint: its document has loaded.
for (let i = 0; i < 200 && LimaInstantRestore.status().lastShowMs == null; i++) await wait(10);
const shownMs = LimaInstantRestore.status().lastShowMs;
const coverNow = tab.linkedBrowser.parentNode?.querySelector(".lima-restore-cover");
const coverDuringLoad = !!coverNow;
coverURI = coverNow?.currentURI?.spec?.slice(0, 15) ?? "";
// The cover is an opaque page in a content process, with scripts off.
const coverFacts = coverNow ? { nullPrincipal: !!coverNow.contentPrincipal?.isNullPrincipal, remote: coverNow.isRemoteBrowser,
  scripts: coverNow.browsingContext?.allowJavascript } : null;
const at = await real;
await wait(600);
const coverAfter = !!tab.linkedBrowser.parentNode?.querySelector(".lima-restore-cover");
const key = SessionStore.getCustomTabValue(tab, "lima-snapshot");
gBrowser.removeTab(tab);
await wait(400);
const afterClose = await LimaBridge.request("snapshots.get", { key });
return { stats: LimaInstantRestore.status(), coverFacts, coverSeen, coverURI, shownMs, coverDuringLoad, loadMs: at ? at - started : null, coverAfter, deletedOnClose: afterClose === null };
"""

REFUSED = r"""
const results = {};
// Off (the default).
Services.prefs.clearUserPref("lima.tabs.instantRestore");
let tab = await openIn(window, args.url + "?off");
results.off = await unload(window, tab);
gBrowser.removeTab(tab);
Services.prefs.setBoolPref("lima.tabs.instantRestore", true);
// A sign-in page.
tab = await openIn(window, args.url.replace("/article", "/account/login"));
results.signIn = await unload(window, tab);
gBrowser.removeTab(tab);
// A container excluded in Remember what you read, and a throwaway container.
Services.prefs.setStringPref("lima.recall.excludedContainers", "2");
tab = await openIn(window, args.url + "?excluded", 2);
results.excludedContainer = await unload(window, tab);
gBrowser.removeTab(tab);
Services.prefs.clearUserPref("lima.recall.excludedContainers");
const settings = Services.prefs.getStringPref("lima.containers.settings", "{}");
Services.prefs.setStringPref("lima.containers.settings", JSON.stringify({ ...JSON.parse(settings || "{}"), 3: { throwaway: true } }));
tab = await openIn(window, args.url + "?throwaway", 3);
results.throwawayContainer = await unload(window, tab);
gBrowser.removeTab(tab);
Services.prefs.setStringPref("lima.containers.settings", settings);
// The same page in an ordinary container is kept (the exclusions above were the reason).
tab = await openIn(window, args.url + "?container", 1);
results.ordinaryContainer = await unload(window, tab);
gBrowser.removeTab(tab);
// A private window.
const win = OpenBrowserWindow({ private: true });
await new Promise(r => win.addEventListener("load", r, { once: true }));
for (let i = 0; i < 100 && !win.gBrowser; i++) await wait(50);
await wait(500);
tab = await openIn(win, args.url + "?private");
results.privateWindow = await unload(win, tab);
win.close();
return results;
"""


def chrome(lima, body, **args):
    value = lima.run_args(COMMON.replace("BODY", body), args)
    if isinstance(value, dict) and "error" in value:
        raise SystemExit(f"script failed: {value}")
    return value


def main():
    app = Path(sys.argv[1]).resolve()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}/article"
    failures, report = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-restore-", dir="/tmp") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            captured = chrome(lima, CAPTURE, url=url)
            html = captured["html"]
            report["snapshotBytes"] = len(html)
            if not captured["pending"] or captured["captured"] != 1 or not html:
                failures.append(f"no copy was kept when the tab unloaded: {dict(captured, html=html[:80])}")
            for needle, why in (("The marsh was quiet", "the article text"), ("rgb(10, 120, 40)", "the linked style sheet"),
                                ("letter-spacing", "the inline style"), ('src="data:image/', "the image as a data URI"),
                                ("Content-Security-Policy", "a policy that blocks every fetch")):
                if needle not in html:
                    failures.append(f"the copy lacks {why}")
            for needle, why in (("<script", "a script"), ("/bg.png", "a background it would fetch"), ("/site.css", "a link to fetch")):
                if needle in html:
                    failures.append(f"the copy keeps {why}")
            SLOW["ms"] = 1500
            restored = chrome(lima, RESTORE)
            SLOW["ms"] = 0
            report.update({key: restored[key] for key in ("coverSeen", "shownMs", "loadMs")})
            if not restored["coverDuringLoad"] or restored["coverURI"] != "data:text/html;":
                failures.append(f"the copy wasn't shown over the loading tab: {restored}")
            if restored["coverFacts"] != {"nullPrincipal": True, "remote": True, "scripts": False}:
                failures.append(f"the cover must be an opaque, remote page without scripts: {restored['coverFacts']}")
            if restored["coverAfter"]:
                failures.append("the cover stayed after the page loaded")
            if not (restored["shownMs"] and restored["loadMs"] and restored["shownMs"] < 600 and restored["shownMs"] * 2 < restored["loadMs"]):
                failures.append(f"the copy didn't appear well before the page: {restored}")
            if not restored["deletedOnClose"]:
                failures.append("closing the tab didn't delete its copy")
            refused = chrome(lima, REFUSED, url=url)
            report["refused"] = {name: value["captured"] for name, value in refused.items()}
            kept = refused.pop("ordinaryContainer")
            if kept["captured"] != 1:
                failures.append(f"an ordinary container's page should be kept: {kept}")
            for name, value in refused.items():
                if value["captured"] or value["key"]:
                    failures.append(f"a copy was kept for {name}: {value}")
        finally:
            server.shutdown()
            lima.shut_down()
    print(json.dumps(report, indent=2))
    if failures:
        raise SystemExit("Instant restore:\n  " + "\n  ".join(failures))
    print("Instant restore: copies kept, shown first and faded, and never where they shouldn't be.")


if __name__ == "__main__":
    main()
