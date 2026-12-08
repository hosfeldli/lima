#!/usr/bin/env python3
"""A site that won't load, in packaged Lima.

A loopback server answers 503 ("no healthy upstream", Server: envoy) the
way a broken proxy does. The check proves:

- the failure is kept for the tab, by site, with its server header and
  protocol (never the address), and a 503 offers the bar on that tab;
- Try Again with Fewer Protections turns tracking protection and the ad
  blocker off for that site only, reloads, and when the page loads keeps
  them (lima.siteFix.sites), with a toast; the site panel's line and
  Restore Protections put them back;
- when the page still fails, every change is put back at once and the
  toast says so, and Report Issue's "This page" says what was tried;
- a single 502 isn't offered (a blip); the second within two minutes is;
- Report Issue's "This page" lists how the page answered and its failures,
  with no addresses.

    python3 browser/tests/site_health.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

STATE = {"healthy": False}


class Site(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def version_string(self):
        return "envoy"

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/down" and not STATE["healthy"] or path == "/always":
            body, status = b"no healthy upstream", 503
        elif path == "/gateway":
            body, status = b"<title>Bad gateway</title>bad gateway", 502
        elif path == "/api":
            body, status = b"{}", 503
        else:
            body, status = b"<!doctype html><title>fine</title><p>fine</p><script>fetch('/api').catch(() => {})</script>", 200
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8" if status != 503 else "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const [origin, step] = arguments;
const win = Services.wm.getMostRecentWindow("navigator:browser");
const { LimaSiteHealth, FIX_PREF } = ChromeUtils.importESModule("resource://lima/LimaSiteHealth.sys.mjs");
const { ContentBlockingAllowList } = ChromeUtils.importESModule("resource://gre/modules/ContentBlockingAllowList.sys.mjs");
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const load = async (url) => {
  const tab = win.gBrowser.addTrustedTab(url);
  win.gBrowser.selectedTab = tab;
  await wait(() => tab.linkedBrowser.currentURI.spec === url && !tab.linkedBrowser.webProgress.isLoadingDocument);
  await new Promise(r => setTimeout(r, 400));
  return tab.linkedBrowser;
};
const bar = browser => win.gBrowser.getNotificationBox(browser).getNotificationWithValue("lima-site-fix");
const toast = () => win.document.getElementById("lima-action-notice")?.textContent ?? "";
const adAllowed = host => Services.prefs.getStringPref("lima.adblock.allow", "").split(/\s+/).includes(host);
"""

FIRST = COMMON + r"""
(async () => {
  const out = {};
  const browser = await load(`${origin}/down`);
  out.failures = LimaSiteHealth.failuresFor(browser);
  out.offered = !!(await wait(() => bar(browser), 5000));
  out.plan = LimaSiteHealth.planFor(browser).map(item => item.id);
  // The report, before trying.
  LimaSiteHealth.noteReportTarget(browser);
  out.reportBefore = await LimaSiteHealth.reportFor(LimaSiteHealth.reportTarget());
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

TRY = COMMON + r"""
(async () => {
  const out = {};
  const browser = win.gBrowser.selectedBrowser;
  const button = bar(browser)?.buttonContainer?.querySelector("button") ?? bar(browser)?.querySelector("button");
  out.button = button?.label ?? button?.textContent ?? null;
  const tried = LimaSiteHealth.tryFewerProtections(browser);
  out.result = await tried;
  out.barGone = !bar(browser);
  out.fix = Services.prefs.getStringPref(FIX_PREF, "");
  out.tracking = ContentBlockingAllowList.includes(browser);
  out.ads = adAllowed(browser.currentURI.host);
  out.toast = toast();
  out.title = browser.contentTitle;
  // The site panel's line.
  const panel = win.document.getElementById("zen-unified-site-data-panel");
  if (panel) {
    const shown = new Promise(r => panel.addEventListener("popupshown", r, { once: true }));
    win.gZenSiteDataPanel?.showPanel?.() ?? panel.openPopup(win.document.getElementById("identity-box") ?? win.document.documentElement);
    await Promise.race([shown, new Promise(r => setTimeout(r, 2000))]);
    await new Promise(r => setTimeout(r, 300));
    const line = win.document.getElementById("lima-site-fix");
    out.panel = line && !line.hidden ? line.textContent : null;
    panel.hidePopup?.();
  }
  out.command = (await LimaSiteHealth.commands()[1].available({ win })) === true;
  out.restored = await LimaSiteHealth.restore(browser.currentURI.host, browser);
  out.afterRestore = { fix: Services.prefs.getStringPref(FIX_PREF, ""), tracking: ContentBlockingAllowList.includes(browser), ads: adAllowed(browser.currentURI.host) };
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

FAILS = COMMON + r"""
(async () => {
  const out = {};
  // Another site (localhost, not 127.0.0.1) that stays down.
  const url = origin.replace("127.0.0.1", "localhost") + "/always";
  const browser = await load(url);
  out.offered = !!(await wait(() => bar(browser), 5000));
  out.result = await LimaSiteHealth.tryFewerProtections(browser);
  out.fix = Services.prefs.getStringPref(FIX_PREF, "");
  out.tracking = ContentBlockingAllowList.includes(browser);
  out.ads = adAllowed("localhost");
  out.toast = toast();
  LimaSiteHealth.noteReportTarget(browser);
  out.report = await LimaSiteHealth.reportFor(browser);
  // A 502 once isn't offered; again within two minutes, it is.
  const gateway = await load(`${origin}/gateway`);
  out.gatewayOnce = !!(await wait(() => bar(gateway), 1500));
  gateway.reload();
  out.gatewayTwice = !!(await wait(() => bar(gateway), 5000));
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1200]}")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-site-health-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            first = run_script(lima.send, "chrome", FIRST, [origin, 1])
            print(json.dumps(first, indent=1))
            if "error" in first:
                raise RuntimeError(first["error"])
            page = [item for item in first["failures"] if item["type"] == "document"]
            check(first, problems, page and page[0]["status"] == 503 and page[0]["server"] == "envoy" and page[0]["host"] == "127.0.0.1",
                  "the page's 503 should be kept with its site and server")
            check(first, problems, page and page[0]["protocol"] == "http/1.1", "the protocol should be kept")
            check(first, problems, all("/down" not in json.dumps(item) for item in first["failures"]), "no addresses should be kept")
            check(first, problems, first["offered"], "a 503 should offer the bar")
            check(first, problems, "tracking" in first["plan"] and "connections" in first["plan"], "the plan should include tracking protection")
            report = "\n".join((first["reportBefore"] or {}).get("lines", []))
            check(first, problems, "Site: 127.0.0.1" in report and "503" in report and "envoy" in report and "no healthy upstream" in report,
                  "the report should say how the page answered")
            check(first, problems, "/down" not in report and "http://" not in report, "the report should hold no addresses")

            STATE["healthy"] = True
            tried = run_script(lima.send, "chrome", TRY, [origin, 2])
            print(json.dumps(tried, indent=1))
            if "error" in tried:
                raise RuntimeError(tried["error"])
            check(tried, problems, tried["button"] == "Try Again with Fewer Protections", "the bar should offer the retry")
            check(tried, problems, tried["result"]["worked"] and tried["barGone"], "the retry should load the page and close the bar")
            check(tried, problems, "127.0.0.1" in tried["fix"] and tried["tracking"], "the changes should be kept for the site")
            check(tried, problems, "fewer protections" in tried["toast"], "a toast should say it loaded with fewer protections")
            check(tried, problems, tried.get("panel") is None or "Fewer protections" in tried["panel"], "the site panel should list the changes")
            check(tried, problems, tried["command"], "⌘K should offer Restore Protections")
            after = tried["afterRestore"]
            check(tried, problems, tried["restored"] and not after["fix"] and not after["tracking"] and not after["ads"],
                  "Restore should put every protection back")

            failed = run_script(lima.send, "chrome", FAILS, [origin, 3])
            print(json.dumps(failed, indent=1))
            if "error" in failed:
                raise RuntimeError(failed["error"])
            check(failed, problems, failed["offered"], "a 503 on another site should offer the bar")
            check(failed, problems, failed["result"]["worked"] is False, "a site still down should count as not fixed")
            check(failed, problems, not failed["fix"] and not failed["tracking"] and not failed["ads"],
                  "a retry that didn't help should put every change back")
            check(failed, problems, "didn't help" in failed["toast"], "the toast should say it didn't help")
            lines = "\n".join(failed["report"]["lines"])
            check(failed, problems, "Tried fewer protections" in lines and "still failing" in lines, "the report should say what was tried")
            check(failed, problems, not failed["gatewayOnce"], "a single 502 shouldn't be offered")
            check(failed, problems, failed["gatewayTwice"], "a second 502 should be offered")
        finally:
            lima.shut_down()
        if problems:
            print("\n".join(problems))
            sys.exit(1)
        print("A 503 offered the retry; fewer protections were kept when the site loaded and put back when it didn't; the report said what happened.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
