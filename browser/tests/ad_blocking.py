#!/usr/bin/env python3
"""Built-in ad blocking: uBlock Origin, shipped in Lima.app, on by default.

On a fresh profile Lima installs the pinned uBlock Origin from inside the
app (no download), with private windows allowed and its own updater off.
A loopback server stands in for a news site and real ad and tracker hosts
(network.dns.localDomains):
- the ad script and tracker never reach the server, the empty ad slot is
  hidden, and the site panel says "Ads blocked: N";
- the site panel's switch lets the site's ads through (and back), via the
  allow list in Settings;
- Settings' switch turns it off and on, and its lists reach uBO;
- uBlock Origin never gets a network response for itself: Lima refuses its
  own requests, so lists update only with Lima;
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
  assert(policy?.userSettings?.some(([name, value]) => name === "autoUpdate" && value === "false"), "uBO's own updater isn't off");
  assert(policy.disableDashboard === true, "uBO's dashboard is still on");
  assert(policy.toOverwrite.filterLists.includes("easylist") && policy.toOverwrite.filterLists.includes("easyprivacy"), "EasyList and EasyPrivacy aren't chosen");
  return { version: addon.version, lists: policy.toOverwrite.filterLists };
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

PANEL = COMMON + """
const [press] = arguments;
run(async () => {
  // uBO counts as the page loads; its count settles a moment later.
  if (!press) await waitFor(() => LimaAdBlock.siteState(window, gBrowser.selectedBrowser).count > 0 || LimaAdBlock.siteState(window, gBrowser.selectedBrowser).allowed, "uBO never counted the page's ads", 60).catch(() => {});
  const panel = document.getElementById("zen-unified-site-data-panel");
  const shown = new Promise(resolve => panel.addEventListener("popupshown", resolve, { once: true }));
  document.getElementById("zen-site-data-icon-button").click();
  await shown;
  const row = await waitFor(() => { const node = document.getElementById("lima-site-adblock"); return node && !node.hidden && node; }, "No ad blocking line in the site panel", 40);
  const label = row.querySelector(".lima-site-cleanup-label").textContent;
  const toggle = row.querySelector(".lima-site-cleanup-toggle");
  const before = toggle.pressed;
  if (press) toggle.click();
  const hidden = new Promise(resolve => panel.addEventListener("popuphidden", resolve, { once: true }));
  panel.hidePopup();
  await hidden;
  return { label, pressed: before };
});
"""

SET_SITE = COMMON + """
const [host, blocking] = arguments;
run(async () => {
  await LimaAdBlock.setSite(host, blocking);
  assert(await LimaAdBlock.ready(), "uBlock Origin didn't come back after the change");
  await sleep(1500);
  return LimaAdBlock.settings().allow;
});
"""

UPDATE = COMMON + """
const [change] = arguments;
run(async () => {
  const status = await LimaAdBlock.update(change);
  if (status.enabled) { assert(await LimaAdBlock.ready(), "uBlock Origin didn't come back"); await sleep(1500); }
  const policy = Services.policies.getExtensionPolicy(UBO_ID);
  return { status, lists: policy.toOverwrite.filterLists, user: policy.toOverwrite.filters };
});
"""

# uBO with its own updater forced back on (as if Lima's setting were
# bypassed) tries to fetch new lists from third parties at once: Lima
# refuses every one of those requests.
FETCH = COMMON + """
run(async () => {
  const { EnterprisePoliciesManager } = ChromeUtils.importESModule("resource://gre/modules/EnterprisePoliciesParent.sys.mjs");
  const policy = structuredClone(Services.policies.getExtensionPolicy(UBO_ID));
  policy.userSettings = policy.userSettings.map(([name, value]) => name === "autoUpdate" ? [name, "true"] : [name, value]);
  policy.advancedSettings = [["autoUpdateDelayAfterLaunch", "2"]];
  const before = LimaAdBlock.refusedRequests;
  EnterprisePoliciesManager.prototype.setExtensionPolicies.call(null, { [UBO_ID]: policy });
  await (await AddonManager.getAddonByID(UBO_ID)).reload();
  await waitFor(() => LimaAdBlock.refusedRequests > before, "uBO never tried to update its lists", 300);
  const refused = LimaAdBlock.refusedRequests - before;
  await LimaAdBlock.reload();
  assert(await LimaAdBlock.ready(), "uBO didn't come back");
  return refused;
});
"""

GUARD = COMMON + """
run(async () => {
  // A response for uBO itself would mean it reached the network on its own.
  return { refused: LimaAdBlock.refusedRequests, responses: globalThis.limaUboResponses ?? 0 };
});
"""

WATCH = """
const done = arguments[arguments.length - 1];
globalThis.limaUboResponses = 0;
Services.obs.addObserver(subject => {
  const channel = subject.QueryInterface(Ci.nsIChannel);
  const principal = channel.loadInfo?.loadingPrincipal ?? channel.loadInfo?.triggeringPrincipal;
  if (principal?.addonId === "uBlock0@raymondhill.net" && /^https?:/.test(channel.URI.spec)) globalThis.limaUboResponses++;
}, "http-on-examine-response");
done(true);
"""

SETTINGS = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 100; i++) {
    const box = document.getElementById("lima-adblock-enabled");
    const lists = [...document.querySelectorAll("[data-list]")];
    if (box && lists.length && lists.some(item => item.checked)) return { checked: box.checked, lists: lists.filter(item => item.checked).map(item => item.dataset.list) };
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
                assert lima.run(WATCH) is True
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
                panel = run_script(send, "chrome", PANEL, [False])
                if "error" in panel or not panel["label"].startswith("Ads blocked: ") or panel["label"] == "Ads blocked: 0" or not panel["pressed"]:
                    raise RuntimeError(f"Site panel: {panel}")

                # The site panel's switch: this site's ads come through, then are blocked again.
                allow = run_script(send, "chrome", SET_SITE, [NEWS, False])
                if allow != [NEWS]:
                    raise RuntimeError(f"Allow list after turning it off for the site: {allow}")
                state, ads = visit()
                if not ads:
                    raise RuntimeError("Turning ad blocking off for the site didn't let its ads load")
                panel_off = run_script(send, "chrome", PANEL, [False])
                if panel_off.get("pressed") is not False:
                    raise RuntimeError(f"Site panel after allowing the site: {panel_off}")
                if run_script(send, "chrome", SET_SITE, [NEWS, True]) != []:
                    raise RuntimeError("The site stayed on the allow list")
                state, ads = visit()
                if ads:
                    raise RuntimeError(f"Ads got through after turning it back on: {ads}")

                # Settings: lists and the switch.
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=privacy"})
                settings = run_script(send, "content", SETTINGS)
                send("Marionette:SetContext", {"value": "chrome"})
                if "error" in settings or not settings["checked"] or sorted(settings["lists"]) != ["ads", "malware", "servers", "trackers"]:
                    raise RuntimeError(f"Settings card: {settings}")
                fewer = run_script(send, "chrome", UPDATE, [{"lists": ["ads"]}])
                if "error" in fewer or "easyprivacy" in fewer["lists"] or "easylist" not in fewer["lists"] or fewer["user"] != ["! Lima: ads"]:
                    raise RuntimeError(f"Lists: {fewer}")
                state, ads = visit()
                if any(host.startswith("pagead2") for host in ads):
                    raise RuntimeError(f"EasyList alone didn't block the ad script: {ads}")
                run_script(send, "chrome", UPDATE, [{"lists": ["ads", "trackers", "malware", "servers"]}])
                off = run_script(send, "chrome", UPDATE, [{"enabled": False}])
                if "error" in off or off["status"]["active"]:
                    raise RuntimeError(f"Turning it off: {off}")
                state, ads = visit()
                if not ads:
                    raise RuntimeError("With ad blocking off, the page's ads still didn't load")
                on = run_script(send, "chrome", UPDATE, [{"enabled": True}])
                if "error" in on or not on["status"]["active"]:
                    raise RuntimeError(f"Turning it on: {on}")
                state, ads = visit()
                if ads:
                    raise RuntimeError(f"Ads got through after turning it back on: {ads}")

                refused = lima.run(FETCH)
                if not isinstance(refused, int) or refused < 1:
                    raise RuntimeError(f"uBO's own list updates weren't refused: {refused}")
                checked = check_pages(lima, port, "signin", "payment", "calls")
                guard = lima.run(GUARD)
                if guard.get("responses"):
                    raise RuntimeError(f"uBlock Origin reached the network on its own: {guard}")
                print(f"uBlock Origin {installed['version']} on by default; ads and trackers blocked "
                      f"({panel['label']}), per-site switch and Settings work; {len(checked)} sign-in, payment and call pages "
                      f"load everything; uBO's own requests refused: {guard['refused']}, reached the network: 0.")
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
