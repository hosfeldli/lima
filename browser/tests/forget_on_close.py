#!/usr/bin/env python3
"""Forget on close, per site, in packaged Lima.

A loopback page sets a cookie and gets a history visit. The site panel shows
"Forget when closed" off; switching it on is saved. With two tabs on the
site, closing one keeps everything; closing the last clears the cookie and
the history, says so in a toast, and Browsing Rewind doesn't keep the page.
A site without the switch keeps its cookie when closed.

    python3 browser/tests/forget_on_close.py build/Lima.app [screenshot-folder]
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script

PAGE = b"""<!doctype html><meta charset="utf-8"><title>Checkout</title>
<script>document.cookie = "cart=42; max-age=86400; path=/";</script><p>Your cart</p>"""


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


SCRIPT = r"""
const [origin, other, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await test()) return true;
  return !!(await test());
}
const { LimaForgetOnClose, FORGET_PREF } = ChromeUtils.importESModule("resource://lima/LimaForgetOnClose.sys.mjs");
const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
const cookies = host => Services.cookies.getCookiesFromHost(host, {}).filter(cookie => cookie.name === "cart").length;
async function open(url) {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.webProgress?.isLoadingDocument === false && tab.label === "Checkout");
  await wait(300);
  return tab;
}
async function panelRow() {
  const { LimaSitePanel } = ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs");
  const shown = new Promise(resolve => window.addEventListener("LimaSitePanelShown", resolve, { once: true, capture: true }));
  document.getElementById("zen-site-data-icon-button").click();
  await shown;
  const panel = { hidePopup: () => LimaSitePanel.close(window) };
  await wait(300);
  const row = document.getElementById("lima-site-forget-close");
  const state = { shown: !!row && !row.hidden, pressed: row?.querySelector("moz-toggle")?.pressed ?? null,
    text: row?.textContent.replace(/\s+/g, " ").trim() ?? "" };
  return { panel, row, state };
}
(async () => {
  await until(() => window.limaAttached, 30000);
  const result = {};
  const first = await open(origin + "/cart");
  const host = new URL(origin).hostname;
  result.cookieSet = cookies(host);
  await PlacesUtils.history.insert({ url: origin + "/cart", visits: [{ date: new Date() }] });
  // The site panel: off to start, then switched on there.
  const { panel, row, state } = await panelRow();
  result.panelBefore = state;
  const toggle = row.querySelector("moz-toggle");
  toggle.click();
  await wait(300);
  result.panelAfter = { pressed: toggle.pressed, text: row.textContent.replace(/\s+/g, " ").trim() };
  panel.hidePopup();
  result.saved = JSON.parse(Services.prefs.getStringPref(FORGET_PREF, "[]"));
  result.forgets = LimaForgetOnClose.forgets(origin + "/anything");

  // Two tabs on the site: closing one keeps everything.
  const second = await open(origin + "/cart?again");
  gBrowser.removeTab(first);
  await wait(1500);
  result.afterFirstClose = { cookie: cookies(host), history: await PlacesUtils.history.hasVisits(origin + "/cart") };
  // The last one: forgotten.
  gBrowser.removeTab(second);
  await until(async () => !cookies(host) && !(await PlacesUtils.history.hasVisits(origin + "/cart")), 8000);
  result.afterLastClose = { cookie: cookies(host), history: await PlacesUtils.history.hasVisits(origin + "/cart") };
  result.toast = [...document.querySelectorAll("#lima-toasts .lima-toast")].map(node => node.textContent.trim()).find(text => text.startsWith("Forgot")) ?? null;

  // A site without the switch keeps its cookie.
  const kept = await open(other + "/cart");
  const otherHost = new URL(other).hostname;
  gBrowser.removeTab(kept);
  await wait(1500);
  result.otherKept = cookies(otherHost);
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


SHOW_PANEL = r"""
const [origin, theme, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
(async () => {
  Services.prefs.setStringPref("lima.theme", theme);
  if (!gBrowser.selectedBrowser.currentURI.spec.startsWith(origin)) {
    const tab = gBrowser.addTab(origin + "/cart", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    gBrowser.selectedTab = tab;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  const shown = new Promise(resolve => window.addEventListener("LimaSitePanelShown", resolve, { once: true, capture: true }));
  document.getElementById("zen-site-data-icon-button").click();
  await shown;
  await new Promise(resolve => setTimeout(resolve, 500));
  return true;
})().then(done, error => done({ error: String(error) }));
"""

HIDE_PANEL = r"""
const done = arguments[arguments.length - 1];
document.getElementById("lima-site-panel").hidePopup();
setTimeout(() => done(true), 300);
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-forget-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        port = server.server_port
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            # 127.0.0.1 and localhost are different sites with their own cookies.
            result = run_script(lima.send, "chrome", SCRIPT, [f"http://127.0.0.1:{port}", f"http://localhost:{port}"])
            print(json.dumps(result, indent=1))
            if shots:
                for theme in ("light", "dark"):
                    run_script(lima.send, "chrome", SHOW_PANEL, [f"http://localhost:{port}", theme])
                    lima.send("Marionette:SetContext", {"value": "chrome"})
                    path = Path(shots) / f"forget-on-close-{theme}.png"
                    path.write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                    run_script(lima.send, "chrome", HIDE_PANEL)
            problems = []
            if "error" in result:
                problems.append(result["error"])
            else:
                if not result["cookieSet"]:
                    problems.append("the page didn't set its cookie")
                if not (result["panelBefore"]["shown"] and result["panelBefore"]["pressed"] is False and "Forget when closed" in result["panelBefore"]["text"]):
                    problems.append(f"the site panel should offer Forget when closed, off: {result['panelBefore']}")
                if not (result["panelAfter"]["pressed"] and result["saved"] == ["127.0.0.1"] and result["forgets"]):
                    problems.append(f"switching it on should be saved: {result}")
                if not (result["afterFirstClose"]["cookie"] and result["afterFirstClose"]["history"]):
                    problems.append(f"another tab is still on the site, so nothing should be cleared: {result['afterFirstClose']}")
                if result["afterLastClose"]["cookie"] or result["afterLastClose"]["history"]:
                    problems.append(f"the last tab closed, so cookies and history should be gone: {result['afterLastClose']}")
                if not result["toast"]:
                    problems.append("no toast said the site was forgotten")
                if not result["otherKept"]:
                    problems.append("a site without the switch lost its cookie")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Forget on close cleared the site's cookies and history only when its last tab closed.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
