#!/usr/bin/env python3
"""Lima's site panel and the lime site button (D5) in packaged Lima.

Local servers stand in for an ordinary http site, a secure site (two
throwaway certificate authorities trusted in the test profile only) and a
site with a very long name (network.dns.localDomains). The check proves:

- the button at the end of the address field is the lime (Lima's lime
  token), on a plate that changes on hover and while pressed, with a focus
  ring, and its glyph keeps 3:1 against the field in light, dark and tinted
  toolbars;
- clicking it opens Lima's panel, never Zen's;
- the header says the connection in plain words: Not secure for http (the
  button wears an amber dot), Secure for https, and Certificate changed
  with certificate memory's Details… and It's Expected after the site's
  certificate changes issuer;
- a granted permission (the camera) shows inline and its switch blocks it;
  a location in use marks the button and its row;
- tracking protection's switch adds and removes the site's exception;
  uBlock Origin's line has its count and leads to uBO's own switch;
- Forget when closed's switch saves and clears the site;
- Clear Site Data clears the site's cookies, and Undo puts them back;
- the keyboard opens it (Return on the button), moves through it (arrows)
  and closes it (Esc), with focus back on the button;
- no text runs outside the panel, even for a very long host;
- private windows get the panel without the features they never use;
- Censor Mode leaves the button inert.

Screenshots of the button and the panel in light and dark go to
build/site-panel/ for a person to look at (headless Lima doesn't draw
popups, so the panel's content is shown in the window for the picture).

    python3 browser/tests/site_panel.py build/Lima.app
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima, run_script
from tls_fixture import Authority, HTTPSServer, trust_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "site-panel"
PLAIN = "plain.lima.test"
SECURE = "secure.lima.test"
LONG = "a-really-long-subdomain-name-that-has-to-wrap-inside-the-site-panel.lima.test"


class Page(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        body = b"<!doctype html><meta charset=utf-8><title>site panel test</title><body style='font:15px system-ui'>Hello from a test site."
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Set-Cookie", "lima_panel=signed-in; Path=/; Max-Age=3600; SameSite=Lax")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0] ?? {};
const win = Services.wm.getMostRecentWindow("navigator:browser");
const doc = win.document;
const { LimaSitePanel } = ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await sleep(100); } return null; };
const anchor = () => doc.getElementById("zen-site-data-icon-button");
const panel = () => doc.getElementById("lima-site-panel");
const zen = () => doc.getElementById("zen-unified-site-data-panel");
const load = async (url, w = win) => {
  Services.obs.notifyObservers(null, "net:prune-all-connections");
  const tab = w.gBrowser.addTrustedTab(url);
  w.gBrowser.selectedTab = tab;
  await wait(() => tab.linkedBrowser.currentURI.spec === url && !tab.linkedBrowser.webProgress.isLoadingDocument
    && tab.linkedBrowser.contentTitle === "site panel test");
  await sleep(500);
  return tab;
};
const clickAnchor = async () => {
  // A click just after the panel closed is the one that closed it (Lima ignores it), so wait a beat.
  const since = Date.now() - (panel()?.limaHiddenAt ?? 0);
  if (since < 300) await sleep(300 - since);
  const shown = new Promise(r => win.addEventListener("LimaSitePanelShown", r, { once: true, capture: true }));
  anchor().click();
  await Promise.race([shown, sleep(3000)]);
  await sleep(250);
};
const text = node => node?.textContent?.replace(/\s+/g, " ").trim() ?? null;
const visible = node => !!node && !node.closest("[hidden]") && node.getClientRects().length > 0;
// Any CSS colour (rgb(), oklab(), color-mix(), #hex), as painted: one pixel.
const pixel = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
pixel.width = pixel.height = 1;
const rgba = value => {
  const text = String(value ?? "").trim();
  if (!text || text === "none" || /^url\(/.test(text)) return null;
  const context = pixel.getContext("2d", { willReadFrequently: true });
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = "rgba(0, 0, 0, 0)";
  context.fillStyle = text;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: a / 255 };
};
const over = (top, under) => {
  const a = top.a + under.a * (1 - top.a);
  if (!a) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = key => (top[key] * top.a + under[key] * under.a * (1 - top.a)) / a;
  return { r: mix("r"), g: mix("g"), b: mix("b"), a };
};
const lum = c => [c.r, c.g, c.b].map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
/** What's painted under the button: its plate over the address field over the toolbar. */
const groundOf = () => {
  const layers = [getComputedStyle(anchor()).backgroundColor, getComputedStyle(doc.getElementById("urlbar-background") ?? anchor()).backgroundColor];
  for (let node = doc.getElementById("urlbar"); node && node.nodeType === 1; node = node.parentElement) layers.push(getComputedStyle(node).backgroundColor);
  layers.push(getComputedStyle(doc.documentElement).getPropertyValue("--lima-bg"));
  let color = { r: 0, g: 0, b: 0, a: 0 };
  for (const layer of layers) {
    const value = rgba(layer);
    if (!value) continue;
    color = over(color, value);
    if (color.a >= 0.999) break;
  }
  return color;
};
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

# The button: lime, a plate that changes, a ring, 3:1 in light, dark and tints.
BUTTON = COMMON + r"""
run(async () => {
  const out = {};
  await load(args.url);
  const tint = ChromeUtils.importESModule("resource://lima-ui/web-surface.sys.mjs");
  for (const theme of ["light", "dark"]) {
    Services.prefs.setStringPref("lima.theme", theme);
    await sleep(400);
    const image = anchor().querySelector("image");
    const style = getComputedStyle(image);
    const root = getComputedStyle(doc.documentElement);
    const states = {};
    // Read each state as it settles, not mid-transition.
    anchor().style.transition = "none";
    for (const lock of ["", ":hover", ":active"]) {
      if (lock) InspectorUtils.addPseudoClassLock(anchor(), lock);
      if (lock === ":active") InspectorUtils.addPseudoClassLock(anchor(), ":hover");
      states[lock || "rest"] = getComputedStyle(anchor()).backgroundColor;
      InspectorUtils.clearPseudoClassLocks(anchor());
    }
    InspectorUtils.addPseudoClassLock(anchor(), ":focus-visible");
    const ring = getComputedStyle(anchor()).outlineStyle;
    anchor().style.removeProperty("transition");
    InspectorUtils.clearPseudoClassLocks(anchor());
    const rind = rgba(style.stroke) ?? rgba(style.color);
    out[theme] = { image: style.listStyleImage, stroke: style.stroke, fill: style.fill, signalInk: root.getPropertyValue("--lima-signal-ink").trim(),
      states, ring, contrast: +ratio(rind, groundOf()).toFixed(2), width: anchor().getBoundingClientRect().width,
      label: anchor().getAttribute("aria-label"), haspopup: anchor().getAttribute("aria-haspopup") };
    // Tinted toolbars (LimaWebSurface), from pale to deep and saturated.
    out[theme].tints = {};
    for (const color of ["#f6f1e3", "#cfe9a6", "#3c8c3c", "#ffd400", "#1a2b6d", "#7a1f1f"]) {
      const c = { r: parseInt(color.slice(1, 3), 16), g: parseInt(color.slice(3, 5), 16), b: parseInt(color.slice(5, 7), 16), a: 1 };
      const colors = tint.toolbarColors(c);
      const element = doc.documentElement;
      for (const [name, value] of Object.entries(colors)) if (typeof value === "string") element.style.setProperty(`--lima-tint-${name.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, value);
      element.setAttribute("lima-tint", colors.tone);
      await sleep(50);
      const tinted = rgba(getComputedStyle(anchor().querySelector("image")).stroke);
      out[theme].tints[color] = +ratio(tinted, groundOf()).toFixed(2);
      element.removeAttribute("lima-tint");
      for (const name of Object.keys(colors)) element.style.removeProperty(`--lima-tint-${name.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`);
    }
  }
  Services.prefs.setStringPref("lima.theme", "light");
  // A click opens Lima's panel, not Zen's.
  await clickAnchor();
  out.opened = { lima: panel()?.state ?? null, zen: zen()?.state ?? null, expanded: anchor().getAttribute("aria-expanded"),
    role: panel()?.getAttribute("role"), labelled: doc.getElementById(panel()?.getAttribute("aria-labelledby") ?? "")?.textContent ?? null };
  await LimaSitePanel.close(win);
  // Zen's own way in (gUnifiedExtensions with Zen's panel) also leads here.
  win.gUnifiedExtensions.togglePanel(null, null, zen(), "unified-extensions-view", anchor());
  await wait(() => LimaSitePanel.isOpen(win), 3000);
  out.zenPath = { lima: panel()?.state, zen: zen()?.state };
  await LimaSitePanel.close(win);
  return out;
});
"""

# The header for http, https and a changed certificate.
HEADER = COMMON + r"""
run(async () => {
  const tab = args.reuse ? win.gBrowser.selectedTab : await load(args.url);
  if (args.reuse) {
    Services.obs.notifyObservers(null, "net:prune-all-connections");
    Services.obs.notifyObservers(null, "net:cancel-all-connections");
    tab.linkedBrowser.reloadWithFlags(Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_CACHE);
    await wait(() => !tab.linkedBrowser.webProgress.isLoadingDocument && tab.linkedBrowser.contentTitle === "site panel test");
    await sleep(800);
  }
  await wait(() => anchor().hasAttribute("lima-site-button"), 3000);
  await sleep(300);
  LimaSitePanel.paintButton(win);
  await clickAnchor();
  const state = doc.getElementById("lima-site-connection-state");
  const cert = doc.getElementById("lima-site-cert");
  const out = { open: LimaSitePanel.isOpen(win), host: text(doc.getElementById("lima-site-host")), kind: state?.dataset.kind, tone: state?.dataset.tone,
    words: text(state), mark: anchor().getAttribute("lima-site-mark"), label: anchor().getAttribute("aria-label"),
    cert: visible(cert) ? { text: text(cert), buttons: [...cert.querySelectorAll("button")].map(b => b.textContent) } : null,
    certificateButton: visible(doc.getElementById("lima-site-certificate")),
    actions: [...doc.querySelectorAll("#lima-site-panel .lima-sp-action")].map(b => b.getAttribute("aria-label")) };
  await LimaSitePanel.close(win);
  return out;
});
"""

# Permissions, tracking protection, uBO, Forget when closed, Clear with Undo.
CONTROLS = COMMON + r"""
const { SitePermissions } = ChromeUtils.importESModule("resource:///modules/SitePermissions.sys.mjs");
const { LimaForgetOnClose } = ChromeUtils.importESModule("resource://lima/LimaForgetOnClose.sys.mjs");
const { ContentBlockingAllowList } = ChromeUtils.importESModule("moz-src:///toolkit/components/antitracking/ContentBlockingAllowList.sys.mjs");
run(async () => {
  const out = {};
  const tab = await load(args.url);
  const browser = tab.linkedBrowser;
  const principal = browser.contentPrincipal;
  // A camera you allowed shows inline, and its switch blocks it.
  SitePermissions.setForPrincipal(principal, "camera", SitePermissions.ALLOW);
  await clickAnchor();
  const camera = () => doc.querySelector('#lima-site-panel .lima-site-permission[data-permission="camera"]');
  out.cameraBefore = camera() ? { state: camera().dataset.state, text: text(camera()), pressed: camera().querySelector("moz-toggle")?.pressed } : null;
  camera()?.querySelector("moz-toggle")?.click();
  await sleep(300);
  out.cameraAfter = { row: camera()?.dataset.state, stored: SitePermissions.getForPrincipal(principal, "camera").state === SitePermissions.BLOCK,
    hint: visible(doc.querySelector("#lima-site-permissions .lima-sp-hint")) };
  // ⌘K's Show Site Settings opens the panel at that permission, focused.
  await LimaSitePanel.close(win);
  await sleep(300);
  const { LimaSiteSettings } = ChromeUtils.importESModule("resource://lima/LimaSiteSettings.sys.mjs");
  await LimaSiteSettings.showPanel(win, tab, "camera");
  await sleep(300);
  out.showAt = { open: LimaSitePanel.isOpen(win), focused: !!camera()?.contains(doc.activeElement) || camera()?.querySelector("moz-toggle") === doc.activeElement };
  // Tracking protection: the switch adds the site's exception, and takes it away.
  const tracking = () => doc.querySelector("#lima-site-tracking moz-toggle");
  out.trackingBefore = { pressed: tracking()?.pressed, exception: ContentBlockingAllowList.includes(browser) };
  tracking()?.click();
  await wait(() => ContentBlockingAllowList.includes(browser), 3000);
  out.trackingOff = ContentBlockingAllowList.includes(browser);
  await wait(() => !browser.webProgress.isLoadingDocument, 5000);
  await sleep(400);
  await LimaSitePanel.close(win);
  await clickAnchor();
  out.trackingShown = tracking()?.pressed;
  tracking()?.click();
  await wait(() => !ContentBlockingAllowList.includes(browser), 3000);
  out.trackingOn = !ContentBlockingAllowList.includes(browser);
  await wait(() => !browser.webProgress.isLoadingDocument, 5000);
  await sleep(400);
  await LimaSitePanel.close(win);
  await clickAnchor();
  // uBlock Origin: its count, and its own popup for the site switch.
  const ads = doc.getElementById("lima-site-ads");
  out.ads = ads ? { text: text(ads), limaSwitch: !!ads.querySelector("moz-toggle"), opens: text(ads.querySelector("#lima-site-ads-open")) } : null;
  // Forget when closed.
  const forget = () => doc.querySelector("#lima-site-forget-close moz-toggle");
  out.forgetBefore = { pressed: forget()?.pressed, saved: LimaForgetOnClose.forgets(browser.currentURI.spec) };
  forget()?.click();
  await sleep(200);
  out.forgetOn = LimaForgetOnClose.forgets(browser.currentURI.spec);
  forget()?.click();
  await sleep(200);
  out.forgetOff = !LimaForgetOnClose.forgets(browser.currentURI.spec);
  // A location in use marks the button and its row.
  win.gBrowser.updateBrowserSharing(browser, { geo: true });
  await sleep(300);
  out.inUse = { mark: anchor().getAttribute("lima-site-mark"), kinds: anchor().getAttribute("lima-site-in-use"), label: anchor().getAttribute("aria-label") };
  await LimaSitePanel.close(win);
  await clickAnchor();
  const geo = doc.querySelector('#lima-site-panel .lima-site-permission[data-permission="geo"]');
  out.inUse.row = geo ? text(geo) : null;
  await LimaSitePanel.close(win);
  win.gBrowser.updateBrowserSharing(browser, { geo: false });
  await sleep(300);
  out.inUse.after = anchor().getAttribute("lima-site-mark");
  // Clear Site Data, then Undo.
  const cookies = () => Services.cookies.getCookiesFromHost(args.host, {}).filter(c => c.name === "lima_panel").length;
  out.cookiesBefore = cookies();
  await clickAnchor();
  doc.getElementById("lima-site-clear")?.click();
  await wait(() => !cookies(), 5000);
  out.cookiesCleared = cookies();
  out.panelClosed = !LimaSitePanel.isOpen(win);
  const toast = await wait(() => doc.getElementById("lima-action-notice"), 3000);
  out.toast = text(toast);
  toast?.querySelector(".lima-toast-undo")?.click();
  await wait(() => cookies(), 3000);
  out.cookiesRestored = cookies();
  SitePermissions.removeFromPrincipal(principal, "camera");
  return out;
});
"""

# The keyboard: Return on the button, arrows inside, Esc back to the button.
FOCUS = COMMON + r"""
run(async () => {
  await load(args.url);
  await sleep(300);
  doc.getElementById("urlbar")?.blur?.();
  anchor().focus();
  await sleep(100);
  return { focused: doc.activeElement === anchor() };
});
"""

WHERE = COMMON + r"""
run(async () => {
  await sleep(350);
  const active = doc.activeElement;
  return { open: LimaSitePanel.isOpen(win), active: active?.id || active?.localName || null, onAnchor: active === anchor(),
    inPanel: !!panel()?.contains(active) };
});
"""

# Nothing runs outside the panel, for every state it's shown in.
OVERFLOW = COMMON + r"""
run(async () => {
  const tab = args.url ? await load(args.url) : win.gBrowser.selectedTab;
  await clickAnchor();
  await sleep(400);
  const body = panel().querySelector(".lima-sp");
  const box = body.getBoundingClientRect();
  const bad = [];
  for (const el of body.querySelectorAll("*")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    if (r.left < box.left - 0.5 || r.right > box.right + 0.5) bad.push(`${el.id || el.className || el.localName}: ${Math.round(r.left)}–${Math.round(r.right)} outside ${Math.round(box.left)}–${Math.round(box.right)}`);
    const style = getComputedStyle(el);
    if (style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1) bad.push(`${el.id || el.className || el.localName} clips: ${el.scrollWidth} > ${el.clientWidth}`);
  }
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.textContent.trim() || !visible(node.parentElement)) continue;
    const range = doc.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5) bad.push(`text "${node.textContent.trim().slice(0, 40)}" outside`);
    }
  }
  const out = { host: text(doc.getElementById("lima-site-host")), width: Math.round(box.width), height: Math.round(box.height), bad,
    sections: [...body.querySelectorAll(".lima-sp-section, .lima-sp-pills, .lima-sp-footer")].filter(visible).map(node => node.id || node.className) };
  await LimaSitePanel.close(win);
  return out;
});
"""

# The panel's content shown in the window for a screenshot (headless Lima
# doesn't draw popups); `restore` puts it back.
SHOW = COMMON + r"""
run(async () => {
  Services.prefs.setStringPref("lima.theme", args.theme);
  await sleep(300);
  await clickAnchor();
  await sleep(300);
  const body = panel().querySelector(".lima-sp");
  await LimaSitePanel.close(win);
  const host = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
  host.id = "lima-site-panel-shot";
  const rect = anchor().getBoundingClientRect();
  host.style.cssText = `position: fixed; top: ${Math.round(rect.bottom + 10)}px; left: ${Math.round(Math.max(8, rect.right - 340))}px; z-index: 2147483000;
    border-radius: var(--lima-panel-radius); overflow: hidden; box-shadow: var(--lima-overlay-shadow); border: 1px solid var(--lima-hairline);`;
  host.append(body);
  doc.documentElement.append(host);
  InspectorUtils.addPseudoClassLock(anchor(), ":hover");
  await sleep(400);
  return true;
});
"""

RESTORE = COMMON + r"""
run(async () => {
  const host = doc.getElementById("lima-site-panel-shot");
  const body = host?.firstElementChild;
  if (body) panel().append(body);
  host?.remove();
  InspectorUtils.clearPseudoClassLocks(anchor());
  return true;
});
"""

PRIVATE = COMMON + r"""
run(async () => {
  const priv = win.OpenBrowserWindow({ private: true });
  await wait(() => priv.gBrowser?.selectedBrowser && priv.document.readyState === "complete" && priv.limaAttached);
  await sleep(1000);
  await load(args.url, priv);
  await wait(() => priv.document.getElementById("zen-site-data-icon-button")?.hasAttribute("lima-site-button"), 3000);
  const opened = await LimaSitePanel.open(priv);
  const d = priv.document;
  const has = id => visible(d.getElementById(id));
  const out = { opened: !!opened, lime: getComputedStyle(d.querySelector("#zen-site-data-icon-button image")).listStyleImage,
    forget: has("lima-site-forget-close"), recall: has("lima-site-recall"), note: d.getElementById("lima-site-note")?.disabled ?? null,
    all: has("lima-site-all-permissions"), clear: has("lima-site-clear"), popout: has("lima-site-popout"), tracking: has("lima-site-tracking") };
  await LimaSitePanel.close(priv);
  priv.close();
  return out;
});
"""

CENSOR = COMMON + r"""
const { LimaCensor } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
run(async () => {
  await load(args.url);
  // Open when Censor Mode starts: it closes.
  await clickAnchor();
  const before = LimaSitePanel.isOpen(win);
  await LimaCensor.set(true);
  await wait(() => doc.documentElement.hasAttribute("lima-censor"), 5000);
  await sleep(400);
  const closedByCensor = !LimaSitePanel.isOpen(win);
  anchor().click();
  await sleep(600);
  const byClick = LimaSitePanel.isOpen(win);
  const byCall = !!(await LimaSitePanel.open(win));
  const pointer = getComputedStyle(doc.getElementById("navigator-toolbox")).pointerEvents;
  await LimaCensor.setUnchecked(false);
  await wait(() => !doc.documentElement.hasAttribute("lima-censor"), 5000);
  await sleep(300);
  await clickAnchor();
  const after = LimaSitePanel.isOpen(win);
  await LimaSitePanel.close(win);
  return { before, closedByCensor, byClick, byCall, pointer, after };
});
"""

SETUP = r"""
const done = arguments[arguments.length - 1];
const [hosts] = arguments;
Services.prefs.setStringPref("network.dns.localDomains", hosts);
Services.prefs.setBoolPref("dom.security.https_first", false);
Services.prefs.setBoolPref("dom.security.https_first_schemeless", false);
Services.prefs.setBoolPref("dom.security.https_only_mode", false);
Services.prefs.setBoolPref("network.stricttransportsecurity.preloadlist", false);
(async () => {
  const start = Date.now();
  while (!Services.wm.getMostRecentWindow("navigator:browser")?.limaAttached && Date.now() - start < 30000) await new Promise(r => setTimeout(r, 200));
  // Lima Search opens on a new window; close it so it doesn't cover things.
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const scrim = win.document.getElementById("lima-search-scrim");
  if (scrim && !scrim.hidden) ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs").LimaSearchPanel.toggle(win);
  return true;
})().then(done, error => done({ error: String(error) }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1500]}")


def step(lima, script, args, name):
    result = run_script(lima.send, "chrome", script, [args])
    print(name, json.dumps(result, indent=1)[:3000])
    if isinstance(result, dict) and "error" in result:
        raise RuntimeError(f"{name}: {result['error']}\n{result.get('stack', '')}")
    return result


def keys(lima, *values):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    actions = []
    for value in values:
        actions += [{"type": "keyDown", "value": value}, {"type": "keyUp", "value": value}]
    lima.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keyboard", "actions": actions}]})
    lima.send("WebDriver:ReleaseActions", {})


ENTER, ESCAPE, RIGHT, DOWN = "", "", "", ""


def main(app):
    SHOTS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lima-site-panel-", dir="/tmp") as folder:
        root = Path(folder)
        one, two = Authority(root / "ca", "Lima Panel CA One"), Authority(root / "ca", "Lima Panel CA Two")
        first, other = one.issue(SECURE), two.issue(SECURE)
        secure = HTTPSServer(*first, handler=Page)
        plain = ThreadingHTTPServer(("127.0.0.1", 0), Page)
        threading.Thread(target=plain.serve_forever, daemon=True).start()
        http_url = f"http://{PLAIN}:{plain.server_address[1]}/"
        long_url = f"http://{LONG}:{plain.server_address[1]}/"
        https_url = f"https://{SECURE}:{secure.port}/"
        lima = Lima(app, root)
        problems = []
        try:
            lima.start()
            run_script(lima.send, "chrome", trust_script(), [[one.base64(), two.base64()]])
            run_script(lima.send, "chrome", SETUP, [",".join([PLAIN, SECURE, LONG])])

            r = step(lima, BUTTON, {"url": https_url}, "button")
            for theme in ("light", "dark"):
                t = r[theme]
                check(t, problems, "lime.svg" in t["image"], f"{theme}: the button should show the lime")
                check(t, problems, len({t["states"]["rest"], t["states"][":hover"], t["states"][":active"]}) == 3
                      and "rgba(0, 0, 0, 0)" not in t["states"].values(), f"{theme}: the plate should show at rest and change on hover and while pressed")
                check(t, problems, t["ring"] == "solid", f"{theme}: focus should get a ring")
                check(t, problems, t["contrast"] >= 3, f"{theme}: the glyph should keep 3:1 against the field")
                check(t, problems, all(value >= 3 for value in t["tints"].values()), f"{theme}: the glyph should keep 3:1 on tinted toolbars")
                check(t, problems, t["haspopup"] == "dialog" and (t["label"] or "").startswith("Site controls for secure.lima.test"), f"{theme}: the button should say what it is")
            check(r, problems, r["opened"]["lima"] == "open" and r["opened"]["zen"] in ("closed", None) and r["opened"]["expanded"] == "true"
                  and r["opened"]["role"] == "dialog" and r["opened"]["labelled"] == "secure.lima.test", "the button should open Lima's panel, not Zen's")
            check(r, problems, r["zenPath"]["lima"] == "open" and r["zenPath"]["zen"] in ("closed", None), "Zen's way in should open Lima's panel too")

            r = step(lima, HEADER, {"url": http_url}, "http")
            check(r, problems, r["open"] and r["kind"] == "not-secure" and r["tone"] == "caution" and "Not secure" in r["words"], "http should say Not secure")
            check(r, problems, r["mark"] == "caution" and "Not secure" in (r["label"] or ""), "http should put an amber dot on the button and say so")
            check(r, problems, r["actions"] == ["Share this page", "Capture the whole page", "Bookmark this page", "Save page to Notebook", "Inspect page"],
                  "the quick actions should be labelled")

            r = step(lima, HEADER, {"url": https_url}, "https first visit")
            check(r, problems, r["kind"] == "secure" and r["tone"] == "ok" and "Lima Panel CA One" in r["words"] and r["mark"] is None and r["cert"] is None
                  and r["certificateButton"], "https should say Secure and who verified it, with the certificate a click away")

            secure.use(*other)
            r = step(lima, HEADER, {"reuse": True}, "certificate changed")
            check(r, problems, r["kind"] == "changed" and r["tone"] in ("caution", "bad") and r["mark"] in ("caution", "bad")
                  and r["cert"] and r["cert"]["buttons"] == ["Details…", "It's Expected"] and "Lima Panel CA Two" in r["cert"]["text"],
                  "a changed certificate should say so in the header, with certificate memory's Details and It's Expected")
            secure.use(*first)

            r = step(lima, CONTROLS, {"url": http_url, "host": PLAIN}, "controls")
            check(r, problems, r["cameraBefore"] and r["cameraBefore"]["state"] == "allow" and r["cameraBefore"]["pressed"] and "Camera" in r["cameraBefore"]["text"],
                  "a camera you allowed should show inline, switched on")
            check(r, problems, r["cameraAfter"]["row"] == "block" and r["cameraAfter"]["stored"] and r["cameraAfter"]["hint"], "its switch should block the camera and offer a reload")
            check(r, problems, r["showAt"]["open"] and r["showAt"]["focused"], "Show Site Settings should open the panel focused on that permission")
            check(r, problems, r["trackingBefore"]["pressed"] and not r["trackingBefore"]["exception"] and r["trackingOff"] and r["trackingShown"] is False and r["trackingOn"],
                  "tracking protection's switch should add and remove the site's exception")
            check(r, problems, r["ads"] and not r["ads"]["limaSwitch"] and r["ads"]["opens"] == "uBlock Origin…" and ("Nothing blocked" in r["ads"]["text"] or "Blocked" in r["ads"]["text"]),
                  "uBlock Origin's line should show its count and lead to its own switch")
            check(r, problems, r["forgetBefore"]["pressed"] is False and r["forgetOn"] and r["forgetOff"], "Forget when closed should switch on and off")
            check(r, problems, r["inUse"]["mark"] == "in-use" and "geo" in (r["inUse"]["kinds"] or "") and "Location in use" in (r["inUse"]["label"] or "")
                  and "In use now" in (r["inUse"]["row"] or "") and r["inUse"]["after"] != "in-use", "a location in use should mark the button and its row")
            check(r, problems, r["cookiesBefore"] >= 1 and r["cookiesCleared"] == 0 and r["panelClosed"] and "Cleared lima.test" in (r["toast"] or "")
                  and r["cookiesRestored"] >= 1, "Clear Site Data should clear the cookies, and Undo bring them back")

            r = step(lima, FOCUS, {"url": http_url}, "focus")
            check(r, problems, r["focused"], "the button should take focus")
            keys(lima, ENTER)
            opened = step(lima, WHERE, {}, "keyboard open")
            keys(lima, RIGHT)
            right = step(lima, WHERE, {}, "arrow right")
            keys(lima, DOWN, DOWN)
            down = step(lima, WHERE, {}, "arrow down")
            keys(lima, ESCAPE)
            closed = step(lima, WHERE, {}, "escape")
            check(opened, problems, opened["open"] and opened["active"] == "lima-site-share", "Return should open the panel with focus on Share")
            check(right, problems, right["active"] == "lima-site-capture", "→ should move along the actions")
            check(down, problems, down["inPanel"] and down["active"] not in ("lima-site-capture", "lima-site-share"), "↓ should move through the panel")
            check(closed, problems, not closed["open"] and closed["onAnchor"], "Esc should close it and put focus back on the button")

            for name, url in (("http", http_url), ("https", https_url), ("long host", long_url)):
                r = step(lima, OVERFLOW, {"url": url}, f"overflow {name}")
                check(r, problems, not r["bad"] and r["width"] <= 342, f"{name}: nothing should run outside the panel")
            check(r, problems, r["host"] == LONG, "the long host should show in full")

            for theme in ("light", "dark"):
                step(lima, SHOW, {"theme": theme}, f"show {theme}")
                lima.send("Marionette:SetContext", {"value": "chrome"})
                (SHOTS / f"site-panel-{theme}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                step(lima, RESTORE, {}, f"restore {theme}")
            run_script(lima.send, "chrome", "const d = arguments[arguments.length - 1]; Services.prefs.setStringPref('lima.theme', 'light'); d(true);", [])

            r = step(lima, PRIVATE, {"url": http_url}, "private window")
            check(r, problems, r["opened"] and "lime.svg" in r["lime"] and r["clear"] and r["tracking"] and not r["forget"] and not r["recall"]
                  and r["note"] is True and not r["all"] and not r["popout"], "a private window should get the panel without what it never uses")

            r = step(lima, CENSOR, {"url": http_url}, "censor")
            check(r, problems, r["before"] and r["closedByCensor"] and not r["byClick"] and not r["byCall"] and r["after"],
                  "Censor Mode should close the panel and leave the button inert")
        finally:
            lima.shut_down()
            secure.close()
            plain.shutdown()
        if problems:
            print("\n".join(problems))
            return 1
        print(f"site_panel: ok (screenshots in {SHOTS})")
        return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
