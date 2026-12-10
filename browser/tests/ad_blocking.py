#!/usr/bin/env python3
"""Ad and tracker blocking is uBlock Origin's own.

On a fresh profile Lima installs the pinned uBlock Origin from inside the
app once (no download), with private windows allowed, and then leaves it to
itself: no admin settings, its own dashboard and list updates, its own
button. Firefox's list-based tracker blocking is off (uBO's privacy lists do
that), Total Cookie Protection stays. A loopback server stands in for a news
site and real ad and tracker hosts (network.dns.localDomains):
- the ad script and tracker never reach the server, the empty ad slot is
  hidden, and Lima reads uBO's count for Report Issue;
- Lima's site panel shows uBO's count and leads to uBO's own popup for the
  site switch, with no ad blocking switch of its own;
- Settings' switch turns uBO off and on, and opens its dashboard;
- a profile from Lima 6.3 (Lima's admin settings, an allow list, the button
  tucked away) is handed back once: the allowed site stays allowed, now in
  uBO's own list, Lima's settings are gone and the button is back;
- sign-in, payment and call pages load everything they need.
"""
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script
import adblock_pages
from adblock_pages import ProviderPages, READY, SETUP, check_pages, fresh_tab, load

NEWS = "www.lima-news.com"
AD_HOSTS = ["pagead2.googlesyndication.com", "www.google-analytics.com", "securepubads.g.doubleclick.net"]


class Pages(ProviderPages):
    def do_GET(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host != NEWS:
            return super().do_GET()
        with self.lock:
            self.seen.add((host, self.path.split("?")[0]))
        port = self.server.server_port
        body = f"""<!doctype html><meta charset=utf-8><title>Lima News</title>
<body style="font:15px system-ui">
<h1>Today's story</h1><p>Words people came to read.</p>
<ins id=slot class="adsbygoogle" style="display:block;width:300px;height:250px;background:#eee" data-ad-client="ca-pub-1" data-ad-slot="2"></ins>
<div id=slot2 class="ad-slot" style="width:300px;height:90px;background:#eee"></div>
<script async src="http://pagead2.googlesyndication.com:{port}/pagead/js/adsbygoogle.js"></script>
<script async src="http://www.google-analytics.com:{port}/analytics.js"></script>
<img src="http://securepubads.g.doubleclick.net:{port}/pagead/ad.gif" width=1 height=1>
<p id=end>End</p>""".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


COMMON = """
const done = arguments[arguments.length - 1];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function waitFor(check, message, tries = 150) {
  for (let i = 0; i < tries; i++) { const value = await check(); if (value) return value; await sleep(100); }
  throw new Error(message);
}
const { LimaAdBlock } = ChromeUtils.importESModule("resource://lima/LimaAdBlock.sys.mjs");
const { UBO_ID } = ChromeUtils.importESModule("resource://lima/ui/adblock.sys.mjs");
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

INSTALLED = COMMON + """
const [lockVersion] = arguments;
run(async () => {
  const addon = await AddonManager.getAddonByID(UBO_ID);
  assert(addon?.isActive, "uBlock Origin isn't installed and on");
  assert(addon.version === lockVersion, `Installed ${addon.version}, Lima pins ${lockVersion}`);
  assert(addon.signedState >= AddonManager.SIGNEDSTATE_SIGNED, `uBlock Origin isn't Mozilla-signed (${addon.signedState})`);
  const perms = await ExtensionPermissions.get(UBO_ID);
  assert(perms.permissions.includes("internal:privateBrowsingAllowed"), "Private windows aren't covered");
  const policy = Services.policies.getExtensionPolicy(UBO_ID);
  assert(!policy || !Object.keys(policy).length, `Lima still sets uBO's admin settings: ${JSON.stringify(policy)}`);
  assert(LimaAdBlock.dashboardURL()?.endsWith("/dashboard.html"), "uBO's dashboard isn't there");
  const blockers = ["privacy.trackingprotection.cryptomining.enabled", "privacy.trackingprotection.fingerprinting.enabled", "privacy.trackingprotection.socialtracking.enabled"];
  assert(blockers.every(name => !Services.prefs.getBoolPref(name)), "Firefox's tracker blocking is still on");
  assert(Services.prefs.getIntPref("network.cookie.cookieBehavior") === 5, "Total Cookie Protection should stay");
  return { version: addon.version, category: Services.prefs.getStringPref("browser.contentblocking.category") };
});
"""

COUNT = COMMON + """
run(async () => {
  await waitFor(() => LimaAdBlock.siteState(window, gBrowser.selectedBrowser).count > 0, "uBO never counted the page's ads", 60);
  const shown = new Promise(resolve => window.addEventListener("LimaSitePanelShown", resolve, { once: true, capture: true }));
  document.getElementById("zen-site-data-icon-button").click();
  await shown;
  await sleep(400);
  const panel = document.getElementById("lima-site-panel");
  // The site panel shows uBO's own count and leads to uBO's own popup for
  // the site switch: Lima keeps no switch or allow list of its own.
  const row = document.getElementById("lima-site-ads");
  const line = { old: !!document.getElementById("lima-site-adblock"), text: row?.textContent ?? null,
    limaSwitch: !!row?.querySelector("moz-toggle"), opens: row?.querySelector("#lima-site-ads-open")?.textContent ?? null };
  const hidden = new Promise(resolve => panel.addEventListener("popuphidden", resolve, { once: true }));
  panel.hidePopup();
  await hidden;
  return { count: LimaAdBlock.siteState(window, gBrowser.selectedBrowser).count, limaLine: line.old || line.limaSwitch, line };
});
"""

UPDATE = COMMON + """
const [change] = arguments;
run(async () => {
  const status = await LimaAdBlock.update(change);
  if (status.active) { assert(await LimaAdBlock.ready(), "uBlock Origin didn't come back"); await sleep(1500); }
  return { status };
});
"""

# A profile from Lima 6.3: Lima's allow list and tucked button. The hand-over
# runs once and keeps the site allowed in uBO's own list.
HANDOVER = COMMON + """
const [site] = arguments;
run(async () => {
  const { CustomizableUI } = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");
  CustomizableUI.addWidgetToArea("ublock0_raymondhill_net-browser-action", CustomizableUI.AREA_ADDONS);
  Services.prefs.setStringPref("lima.adblock.allow", site);
  Services.prefs.setBoolPref("lima.adblock.buttonTucked", true);
  Services.prefs.clearUserPref("lima.adblock.handedOver");
  await LimaAdBlock.sync();
  assert(await LimaAdBlock.ready(), "uBO didn't come back after the hand-over");
  await sleep(1500);
  const policy = Services.policies.getExtensionPolicy(UBO_ID);
  return {
    handedOver: Services.prefs.getBoolPref("lima.adblock.handedOver", false),
    oldPrefs: ["lima.adblock.allow", "lima.adblock.buttonTucked"].filter(name => Services.prefs.prefHasUserValue(name)),
    policy: policy && Object.keys(policy).length ? policy : null,
    button: CustomizableUI.getPlacementOfWidget("ublock0_raymondhill_net-browser-action")?.area,
  };
});
"""

PAGE_STATE = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 300 && document.readyState !== "complete"; i++) await new Promise(r => setTimeout(r, 100));
  const hidden = id => { const node = document.getElementById(id); return !node || getComputedStyle(node).display === "none" || node.getBoundingClientRect().height === 0; };
  for (let i = 0; i < 30 && !(hidden("slot") && hidden("slot2")); i++) await new Promise(r => setTimeout(r, 100));
  return { slotHidden: hidden("slot") && hidden("slot2"), slots: [hidden("slot"), hidden("slot2")] };
})().then(done);
"""

SETTINGS = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 100; i++) {
    const box = document.getElementById("lima-adblock-enabled");
    const open = [...document.querySelectorAll(".adblock-settings button")].find(button => /uBlock Origin Settings/.test(button.textContent));
    if (box && open && !box.disabled) return { checked: box.checked, open: !open.disabled };
    await new Promise(r => setTimeout(r, 100));
  }
  return { error: "Settings → Privacy has no ad blocking card" };
})().then(done);
"""


def main(app):
    lock = json.loads((Path(__file__).resolve().parents[1] / "lima.lock.json").read_text())["ublockOrigin"]
    with tempfile.TemporaryDirectory(prefix="lima-adblock-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            port = server.server_port
            news = f"http://{NEWS}:{port}/"
            try:
                lima.start()
                send = lima.send
                names = [NEWS, *AD_HOSTS, *adblock_pages.hosts("signin", "payment", "calls")]
                assert run_script(send, "chrome", SETUP, [names]) is True
                ready = lima.run(READY)
                if not isinstance(ready, dict) or "error" in ready:
                    raise RuntimeError(f"Ad blocking didn't start: {ready}")
                installed = run_script(send, "chrome", INSTALLED, [lock["version"]])
                if "error" in installed:
                    raise RuntimeError(f"Install: {installed}")
                fresh_tab(lima)

                def visit():
                    with Pages.lock:
                        Pages.seen.clear()
                    state = load(lima, news, PAGE_STATE)
                    with Pages.lock:
                        ads = sorted(f"{host}{path}" for host, path in Pages.seen if host in AD_HOSTS)
                    return state, ads

                state, ads = visit()
                if ads or not state["slotHidden"]:
                    raise RuntimeError(f"Ads got through: requested {ads}, slots hidden {state['slots']}")
                counted = run_script(send, "chrome", COUNT)
                line = counted.get("line") or {}
                if ("error" in counted or counted["count"] < 1 or counted["limaLine"] or f"Blocked {counted['count']}" not in (line.get("text") or "")
                        or line.get("opens") != "uBlock Origin…"):
                    raise RuntimeError(f"uBO's count in the site panel, leading to uBO's own switch, and no Lima switch: {counted}")

                # Settings: the switch and uBO's own dashboard.
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=privacy"})
                settings = run_script(send, "content", SETTINGS)
                send("Marionette:SetContext", {"value": "chrome"})
                if "error" in settings or not settings["checked"] or not settings["open"]:
                    raise RuntimeError(f"Settings card: {settings}")
                off = run_script(send, "chrome", UPDATE, [{"enabled": False}])
                if "error" in off or off["status"]["active"]:
                    raise RuntimeError(f"Turning it off: {off}")
                state, ads = visit()
                if not ads:
                    raise RuntimeError("With uBlock Origin off, the page's ads still didn't load")
                on = run_script(send, "chrome", UPDATE, [{"enabled": True}])
                if "error" in on or not on["status"]["active"]:
                    raise RuntimeError(f"Turning it on: {on}")
                state, ads = visit()
                if ads:
                    raise RuntimeError(f"Ads got through after turning it back on: {ads}")

                handover = run_script(send, "chrome", HANDOVER, [NEWS])
                policy = handover.get("policy") or {}
                if "error" in handover or not handover["handedOver"] or handover["oldPrefs"] or handover["button"] != "nav-bar" \
                        or (policy.get("toOverwrite") or {}).get("filterLists") or ["autoUpdate", "true"] not in policy.get("userSettings", []):
                    raise RuntimeError(f"Hand-over from Lima 6.3: {handover}")
                state, ads = visit()
                if not ads:
                    raise RuntimeError("The site allowed in Lima 6.3 should stay allowed in uBO's own list")

                checked = check_pages(lima, port, "signin", "payment", "calls")
                print(f"uBlock Origin {installed['version']} installed once and left to itself; ads and trackers blocked "
                      f"({counted['count']} here), Firefox's tracker blocking off ({installed['category']}); Settings' switch works; "
                      f"6.3's allow list handed over; {len(checked)} sign-in, payment and call pages load everything.")
            except Exception:
                if (root / "browser.log").exists():
                    sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
                raise
            finally:
                server.shutdown()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
