#!/usr/bin/env python3
"""Firefox's and Zen's pages as Lima's, in packaged Lima
(LimaFirefoxPages, docs/architecture/lima-pages.md).

- A site that refuses the connection, and one that doesn't exist, show
  Lima's "can't load this page": a plain title, Firefox's own Try Again
  moved into Lima's actions, Check Connection, Details, Console insights
  listing what LimaSiteHealth kept for the tab, and Orbit, which plays.
  Try Again loads the page once the site is back.
- A self-signed certificate shows Lima's heading over Firefox's own choices:
  no game, no Lima button past it, Advanced and Firefox's exception button
  exactly where Firefox puts them.
- Firefox's Safe Browsing page keeps its Go Back and gains nothing that
  loads the site.
- The new tab and a private window's page show Lima's start; the tab-crashed
  and session-restore pages wear Lima's heading; Firefox View opens
  Browsing Rewind; the error page follows Lima's dark theme.

Screenshots go to build/lima-pages/.

    python3 browser/tests/lima_pages.py build/Lima.app
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "lima-pages"


class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><title>Back</title><p>back</p>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const win = Services.wm.getMostRecentWindow("navigator:browser");
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { let value = null; try { value = await test(); } catch {} if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const actor = browser => browser.browsingContext?.currentWindowGlobal?.getActor("LimaFirefoxPage");
const describe = (browser, data = {}) => actor(browser).sendQuery("describe", data);
const open = async (url, w = win) => {
  const tab = w.gBrowser.addTrustedTab(url);
  w.gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  await wait(async () => (await describe(browser))?.dressed, 15000);
  return browser;
};
"""

NETWORK = COMMON + r"""
(async () => {
  const out = {};
  const refused = await open(`http://127.0.0.1:${args.closed}/page`);
  out.refusedDoc = refused.documentURI.spec.split("&")[0];
  out.refused = await describe(refused);
  // The game plays: start, run a while, switch track.
  await describe(refused, { orbit: "start" });
  await describe(refused, { orbit: "step", seconds: 0.5 });
  out.orbitBefore = (await describe(refused)).orbit;
  await describe(refused, { orbit: "press" });
  out.orbitAfter = (await describe(refused)).orbit;
  out.refusedTab = await wait(() => { const label = win.gBrowser.getTabForBrowser(refused).label; return label.startsWith("Not answering") && label; }, 3000) || win.gBrowser.getTabForBrowser(refused).label;
  const dns = await open("https://lima-pages-test.invalid/");
  out.dns = await describe(dns);
  out.dnsTab = await wait(() => { const label = win.gBrowser.getTabForBrowser(dns).label; return label.startsWith("Can't find") && label; }, 3000) || win.gBrowser.getTabForBrowser(dns).label;
  // Check Connection, from the page: its lines join Console insights.
  await describe(dns, { click: "lima-error-check" });
  out.checked = await wait(async () => { const page = await describe(dns); return page.status && !page.status.startsWith("Checking") && page; }, 20000);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

RETRY = COMMON + r"""
(async () => {
  const browser = win.gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI.spec.includes(`:${args.closed}/`)).linkedBrowser;
  win.gBrowser.selectedTab = win.gBrowser.getTabForBrowser(browser);
  // Firefox's own Try Again, where Lima moved it.
  await browser.browsingContext.currentWindowGlobal.getActor("LimaFirefoxPage").sendQuery("describe", { click: "neterrorTryAgainButton" }).catch(() => null);
  const loaded = await wait(() => !browser.documentURI.spec.startsWith("about:") && browser.contentTitle === "Back", 15000);
  done({ loaded: !!loaded, title: browser.contentTitle });
})().catch(error => done({ error: String(error) + error.stack }));
"""

CERT = COMMON + r"""
(async () => {
  const out = {};
  const browser = await open(`https://localhost:${args.https}/`);
  out.doc = browser.documentURI.spec.split("?")[0];
  out.page = await describe(browser);
  await describe(browser, { click: "advancedButton" });
  await new Promise(r => setTimeout(r, 400));
  out.advanced = await describe(browser);
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

BLOCKED = COMMON + r"""
(async () => {
  // Firefox's Safe Browsing page itself, as the classifier would show it for a
  // deceptive site (Firefox 162 has no local test list to trigger it offline).
  const tab = win.gBrowser.addTrustedTab("about:blocked?e=deceptiveBlocked&u=https%3A//bad.test/&c=UTF-8&d=");
  win.gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  const blocked = await wait(() => browser.documentURI?.spec.startsWith("about:blocked"), 10000);
  if (!blocked) { done({ skipped: browser.documentURI?.spec ?? null }); return; }
  await wait(async () => (await describe(browser))?.dressed, 8000);
  done({ page: await describe(browser) });
})().catch(error => done({ error: String(error) + error.stack }));
"""

OTHERS = COMMON + r"""
(async () => {
  const out = {};
  out.newtab = await describe(await open("about:newtab"));
  out.crashed = await describe(await open("about:tabcrashed"));
  out.restore = await describe(await open("about:sessionrestore"));
  const view = win.gBrowser.addTrustedTab("about:firefoxview");
  win.gBrowser.selectedTab = view;
  out.firefoxView = await wait(() => view.linkedBrowser.currentURI.spec.startsWith("about:lima") && view.linkedBrowser.currentURI.spec, 8000);
  out.notPrivate = await describe(await open("about:privatebrowsing"));
  // Zen opens a private window on an empty tab; about:privatebrowsing shows when a tab opens it.
  const priv = win.OpenBrowserWindow({ private: true });
  await wait(() => priv.gBrowser?.selectedBrowser && priv.gZenStartup, 15000);
  await new Promise(r => setTimeout(r, 1500));
  out.private = await describe(await open("about:privatebrowsing", priv));
  priv.close();
  // Dark: the error page takes Lima's theme.
  Services.prefs.setStringPref("lima.theme", "dark");
  out.dark = await describe(await open("https://lima-pages-dark.invalid/"));
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

THEME = r"""
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("lima.theme", arguments[0]);
setTimeout(() => done(true), 600);
"""


def check(problems, test, message, detail):
    print(f"{'ok  ' if test else 'FAIL'} {message}")
    if not test:
        problems.append(f"{message}: {json.dumps(detail)[:1500]}")


def main(app):
    closed = free_port()
    with tempfile.TemporaryDirectory(prefix="lima-pages-", dir="/tmp") as folder:
        folder = Path(folder)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
                        "-keyout", str(folder / "key.pem"), "-out", str(folder / "cert.pem")], check=True, capture_output=True)
        secure = ThreadingHTTPServer(("127.0.0.1", 0), Site)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(folder / "cert.pem", folder / "key.pem")
        secure.socket = context.wrap_socket(secure.socket, server_side=True)
        threading.Thread(target=secure.serve_forever, daemon=True).start()
        (folder / "run").mkdir()
        lima = Lima(app, folder / "run")
        problems = []

        def shoot(name):
            shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
            SHOTS.mkdir(parents=True, exist_ok=True)
            (SHOTS / f"{name}.png").write_bytes(base64.b64decode(shot))

        def run(script, **args):
            out = run_script(lima.send, "chrome", script, [args])
            print(json.dumps(out, indent=1)[:4000])
            if isinstance(out, dict) and "error" in out:
                raise RuntimeError(out["error"])
            return out

        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 860})
            net = run(NETWORK, closed=closed)
            refused, dns = net["refused"], net["dns"]
            check(problems, refused["dressed"] and refused["kind"] == "network", "a refused connection shows Lima's page", refused)
            check(problems, refused["title"] == "127.0.0.1 isn't answering", "…in plain words", refused["title"])
            check(problems, not refused["firefoxTitleVisible"], "…instead of Firefox's heading", refused)
            check(problems, "neterrorTryAgainButton" in refused["actions"] and "lima-error-check" in refused["actions"],
                  "…with Firefox's Try Again and Check Connection", refused["actions"])
            check(problems, refused["game"], "…and Orbit", refused)
            check(problems, not set(refused["buttons"]) & {"exceptionDialogButton", "copyToClipboardTop"}, "…and none of Firefox's certificate buttons", refused["buttons"])
            check(problems, any("page on 127.0.0.1" in line for line in refused["insights"]),
                  "Console insights list the tab's failed page", refused["insights"])
            check(problems, "Firefox's error" in (refused["details"] or "") and "connectionFailure" in (refused["details"] or ""),
                  "Details name Firefox's error", refused["details"])
            before, after = net["orbitBefore"] or {}, net["orbitAfter"] or {}
            check(problems, before.get("over") is False and after.get("lane") is not None and after.get("lane") != before.get("lane"),
                  "Orbit runs and a press switches track", [before, after])
            check(problems, dns["title"] == "Lima can't find lima-pages-test.invalid", "an unknown site says Lima can't find it", dns["title"])
            check(problems, net["refusedTab"] == "Not answering · 127.0.0.1" and net["dnsTab"] == "Can't find · lima-pages-test.invalid",
                  "failed tabs name the site and what went wrong, not Problem loading page", (net["refusedTab"], net["dnsTab"]))
            checked = net.get("checked") or {}
            check(problems, len(checked.get("insights", [])) > len(dns["insights"]) and any("DNS" in line for line in checked.get("insights", [])),
                  "Check Connection adds what it found to Console insights", checked)
            shoot("network-light")

            with ThreadingHTTPServer(("127.0.0.1", closed), Site) as back:
                threading.Thread(target=back.serve_forever, daemon=True).start()
                retry = run(RETRY, closed=closed)
                check(problems, retry["loaded"], "Firefox's Try Again, in Lima's page, loads the site once it's back", retry)
                back.shutdown()

            cert = run(CERT, https=secure.server_address[1])
            page, advanced = cert["page"], cert["advanced"]
            check(problems, cert["doc"] == "about:certerror" and page["kind"] == "cert", "a self-signed certificate shows Lima's cert page", cert)
            check(problems, not page["game"] and page["actions"] in ([], ["lima-error-check"]),
                  "…with no game and no Lima way past it", page)
            check(problems, page["advanced"] and not page["exception"], "…Firefox's Advanced, with the exception hidden until asked", page)
            check(problems, not set(page["buttons"]) & {"copyToClipboardTop", "advancedPanelReturnButton"}, "…and Firefox's hidden panels stay hidden", page["buttons"])
            check(problems, advanced["exception"], "…and Firefox's own exception button after Advanced", advanced)
            shoot("cert-light")

            blocked = run(BLOCKED)
            if "skipped" in blocked:
                print(f"note: Safe Browsing's local test list didn't block the test page here ({blocked['skipped']}); not verified")
            else:
                page = blocked["page"]
                check(problems, page["kind"] == "blocked" and not page["actions"] and not page["game"],
                      "a Safe Browsing page adds nothing that loads the site", page)
                check(problems, "goBackButton" in page["buttons"], "…and keeps Firefox's Go Back", page["buttons"])
                shoot("blocked-light")

            others = run(OTHERS)
            check(problems, others["newtab"]["start"] and "lima-page-search" in others["newtab"]["buttons"], "the new tab shows Lima's start", others["newtab"])
            check(problems, others["newtab"].get("hint") == "⌘L", "the new tab, opened with ⌘T, suggests ⌘L (this tab)", others["newtab"])
            check(problems, others["crashed"]["title"] == "This tab crashed", "the crashed tab wears Lima's heading", others["crashed"])
            check(problems, others["restore"]["title"] == "Lima closed unexpectedly", "session restore wears Lima's heading", others["restore"])
            check(problems, others["firefoxView"] == "about:lima?view=rewind", "Firefox View opens Browsing Rewind", others["firefoxView"])
            check(problems, others["private"]["start"] and others["private"]["title"] == "This window is private", "a private window's page is Lima's", others["private"])
            check(problems, others["notPrivate"]["title"] == "This window isn't private", "…and says so in an ordinary window", others["notPrivate"])
            check(problems, others["dark"]["theme"] == "dark", "the error page follows Lima's dark theme", others["dark"])
            shoot("network-dark")
        finally:
            lima.shut_down()
            secure.shutdown()
        if problems:
            print("\n".join(problems))
            sys.exit(1)
        print("Firefox's error, crash, new-tab and private pages are Lima's, with Firefox's own choices underneath.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
