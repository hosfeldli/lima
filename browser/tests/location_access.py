#!/usr/bin/env python3
"""Location in packaged Lima: the entitlement, Core Location, the site panel
and the "macOS is blocking Lima's location" bar.

1. Both the launcher and the engine are signed with
   com.apple.security.personal-information.location, and Info.plist explains
   it (NSLocation… usage strings). Without them macOS refuses silently.
2. Gecko uses macOS's Core Location (geo.provider.use_corelocation), not a
   network service that needs an API key.
3. A site you allowed gets a position, and the site panel lists Location.
   (The position comes from Gecko's test provider: nothing asks macOS.)
4. When Gecko starts its location device and macOS hasn't decided, Lima
   asks macOS once (requestWhenInUseAuthorization, which Gecko never calls,
   and macOS 15+ prompts only for), then restarts Gecko's provider when you
   allow it; once macOS has decided it never asks again. CLLocationManager is
   reachable from Lima's process. A stand-in answers for macOS here, and a
   test run never raises the real prompt.
5. When macOS has location off for Lima, allowing a site shows Lima's bar
   with Open Location Settings and Try Again.
6. Every request is answered within 10 s, never waits forever (round 8,
   A2): a page calls getCurrentPosition with no timeout while a stand-in
   for macOS says denied, not yet asked, allowed, or Location Services off,
   and Gecko's provider never answers (a location service that hangs). Each
   gets an error in under 10 s (PERMISSION_DENIED when denied) and the tab
   gets Lima's bar saying why, with Open Location Settings (clicked here
   against a stand-in, so System Settings never opens) and Try Again; not
   yet asked raises macOS's prompt once (the stand-in records it) and
   allowing it restarts Gecko's provider and clears the bar. With the
   provider answering, a watching page gets positions and no stray error
   after the watchdog's time.

macOS's own prompt and a real position need a person: hardware_session.py
--only location.

    python3 browser/tests/location_access.py build/Lima.app [screenshot-folder]
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from site_permissions import COMMON, check, chrome, navigate, screenshot, use_new_tab

ENTITLEMENT = "com.apple.security.personal-information.location"
PAGE = b"""<!doctype html><meta charset="utf-8"><title>Where am I</title>
<p id="status">Ready.</p>
<script>
window.locateBare = () => new Promise(resolve => { const start = performance.now();
  navigator.geolocation.getCurrentPosition(
    position => resolve({ latitude: position.coords.latitude, ms: performance.now() - start }),
    error => resolve({ error: error.code, ms: performance.now() - start })); });
window.watchFor = ms => new Promise(resolve => { const events = [];
  const id = navigator.geolocation.watchPosition(() => events.push("position"), error => events.push("error " + error.code));
  setTimeout(() => { navigator.geolocation.clearWatch(id); resolve(events); }, ms); });
window.locate = () => new Promise(resolve => navigator.geolocation.getCurrentPosition(
  position => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
  error => resolve({ error: error.code }), { timeout: 15000 }));
</script>"""


FALLBACK_CALLS = []


class Page(BaseHTTPRequestHandler):
    def do_POST(self):
        # A location service that never answers (Gecko's provider then waits).
        if self.path.startswith("/hang"):
            time.sleep(90)
        # Lima's network fallback: a stand-in for Google's geolocate.
        if self.path.startswith("/fix"):
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            FALLBACK_CALLS.append({"body": body.decode("utf-8", "replace"), "cookie": self.headers.get("Cookie"), "referer": self.headers.get("Referer")})
            answer = b'{"location":{"lat":48.8584,"lng":2.2945},"accuracy":1200}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(answer)))
            self.end_headers()
            self.wfile.write(answer)
            return
        self.send_response(500)
        self.end_headers()

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_):
        pass


SETUP = COMMON + """
const [origin] = arguments;
run(async () => {
  const corelocation = Services.prefs.getBoolPref("geo.provider.use_corelocation", false);
  const defaultCorelocation = Services.prefs.getDefaultBranch("").getBoolPref("geo.provider.use_corelocation", false);
  // The test provider, so nothing asks macOS, and never open System Settings.
  Services.prefs.setBoolPref("geo.provider.use_corelocation", false);
  Services.prefs.setBoolPref("geo.provider.testing", true);
  Services.prefs.setBoolPref("geo.prompt.open_system_prefs", false);
  Services.prefs.setStringPref("geo.provider.network.url",
    'data:application/json,{"location":{"lat":51.5007,"lng":-0.1246},"accuracy":40}');
  const principal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(origin), {});
  Services.perms.addFromPrincipal(principal, "geo", Services.perms.ALLOW_ACTION);
  const prompt = ChromeUtils.importESModule("resource:///modules/PermissionUI.sys.mjs").PermissionUI.GeolocationPermissionPrompt.prototype;
  return { corelocation, defaultCorelocation, hooked: !!prompt.limaMacBlocked };
});
"""

# macOS 15+ asks only when the app calls requestWhenInUseAuthorization, and
# Gecko doesn't. LimaLocation does when Gecko starts its device and macOS
# hasn't decided. A stand-in for macOS answers here: undecided, then allowed.
ASK = COMMON + """
run(async () => {
  const { LimaLocation, STATUS } = ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs");
  const real = LimaLocation.mac;
  const calls = [];
  // The real Core Location path loads (class and selectors), without asking.
  let classFound = false;
  try {
    const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    const objc = ctypes.open("/usr/lib/libobjc.A.dylib");
    const getClass = objc.declare("objc_getClass", ctypes.default_abi, ctypes.voidptr_t, ctypes.char.ptr);
    classFound = !getClass("CLLocationManager").isNull();
    objc.close();
  } catch (error) { classFound = String(error); }
  let status = STATUS.notDetermined;
  LimaLocation.mac = {
    status: () => { calls.push("status"); return status; },
    request: () => { calls.push("request"); setTimeout(() => { status = STATUS.authorizedWhenInUse; }, 300); },
  };
  let restarted = 0;
  const provider = { QueryInterface: ChromeUtils.generateQI(["nsIGeolocationProvider"]), startup() { restarted++; }, watch() {}, shutdown() {}, setHighAccuracy() {} };
  // Gecko's own signal, as GeolocationService::StartDevice sends it.
  const original = LimaLocation.deviceStarting;
  const done = new Promise(resolve => {
    LimaLocation.deviceStarting = (subject, options) => original.call(LimaLocation, subject, { ...options, force: true }).then(result => { resolve(result); return result; });
  });
  Services.obs.notifyObservers(provider, "geolocation-device-events", "starting");
  const first = await Promise.race([done, sleep(5000).then(() => "no answer")]);
  // Decided already: Lima never asks again.
  LimaLocation.deviceStarting = original;
  const again = await LimaLocation.deviceStarting(provider, { force: true });
  LimaLocation.mac = real;
  // In a test run (Gecko's test provider, headless) Lima doesn't ask for real.
  const applies = LimaLocation.applies();
  return { first, again, restarted, requests: calls.filter(call => call === "request").length, classFound, applies };
});
"""

# Gecko's provider never answers while a stand-in says what macOS would.
SCENARIOS = COMMON + """
const [origin] = arguments;
run(async () => {
  const { LimaLocation, STATUS, LOCATION_BAR } = ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs");
  const real = { mac: LimaLocation.mac, open: LimaLocation.openSettings, starting: LimaLocation.deviceStarting };
  let opened = 0;
  LimaLocation.openSettings = () => { opened++; };
  // As on a real Mac: Lima asks macOS (here the stand-in) when the device starts.
  LimaLocation.deviceStarting = (subject, options) => real.starting.call(LimaLocation, subject, { ...options, force: true });
  // Gecko stops its device soon after the last request ends.
  Services.prefs.setIntPref("geo.timeout", 300);
  const box = gBrowser.getNotificationBox(browser);
  const bar = () => box.getNotificationWithValue(LOCATION_BAR);
  const texts = node => [String(node.messageText?.textContent ?? node.label).trim(),
    [...node.querySelectorAll("button, .notification-button"), ...(node.shadowRoot?.querySelectorAll("button") ?? [])]
      .map(button => button.label || button.textContent.trim()).filter(Boolean)];
  const page = (call, wait) => new Promise(resolve => {
    const mm = browser.messageManager;
    const name = "lima-location-" + Math.random().toString(36).slice(2);
    mm.addMessageListener(name, function listener(message) { mm.removeMessageListener(name, listener); resolve(message.data); });
    mm.loadFrameScript("data:," + encodeURIComponent(`content.wrappedJSObject.${call}.then(result => sendAsyncMessage(${JSON.stringify(name)}, JSON.parse(JSON.stringify(result))))`), false);
    setTimeout(() => resolve({ hung: true }), wait);
  });
  const stopped = async () => { for (let i = 0; i < 100 && LimaLocation.deviceRunning; i++) await sleep(100); };
  const stand = (status, servicesEnabled = true) => {
    const mac = { status: () => mac.value, servicesEnabled: () => servicesEnabled, request: () => { mac.requests++; }, value: status, requests: 0 };
    return mac;
  };
  const results = {};
  async function scenario(name, mac) {
    await stopped();
    bar()?.close();
    LimaLocation.mac = mac;
    LimaLocation.lastAnswer = null;
    LimaLocation.lastFallback = null;
    // No position remembered from earlier requests.
    Services.prefs.setBoolPref("geo.provider.network.debug.requestCache.enabled", false);
    Services.prefs.setStringPref("geo.provider.network.url", origin + "/hang");
    const answer = await page("locateBare()", 20000);
    await sleep(300);
    const shown = bar();
    results[name] = { answer, bar: shown ? texts(shown) : null, lastAnswer: LimaLocation.lastAnswer, fallback: LimaLocation.lastFallback, requests: mac.requests };
    return shown;
  }
  try {
    await scenario("denied", stand(STATUS.denied));
    await scenario("off", stand(STATUS.authorizedWhenInUse, false));
    await scenario("allowedNoFix", stand(STATUS.authorizedWhenInUse));
    // Open Location Settings, against the stand-in.
    const shown = bar();
    // Firefox draws the bar's buttons as moz-button (.notification-button).
    const button = shown && [...shown.querySelectorAll("button, .notification-button"), ...(shown.shadowRoot?.querySelectorAll("button") ?? [])]
      .find(node => (node.label || node.textContent.trim()) === "Open Location Settings");
    button?.click();
    await sleep(200);
    results.openedSettings = opened;
    // Not yet asked: macOS's prompt (the stand-in), then you allow it.
    const asking = stand(STATUS.notDetermined);
    await scenario("notAsked", asking);
    asking.value = STATUS.authorizedWhenInUse;
    for (let i = 0; i < 40 && bar(); i++) await sleep(100);
    results.notAsked.barAfterAllow = !!bar();
    results.notAsked.last = LimaLocation.last;
    // Granted: the provider answers. A watching page gets positions and no stray error.
    await stopped();
    LimaLocation.mac = stand(STATUS.authorizedWhenInUse);
    LimaLocation.lastAnswer = null;
    Services.prefs.clearUserPref("geo.provider.network.debug.requestCache.enabled");
    Services.prefs.setStringPref("geo.provider.network.url",
      'data:application/json,{"location":{"lat":51.5007,"lng":-0.1246},"accuracy":40}');
    results.granted = { answer: await page("locateBare()", 20000) };
    results.granted.watch = await page(`watchFor(${LimaLocation.answerMs + 2500})`, 20000);
    results.granted.lastAnswer = LimaLocation.lastAnswer;
    results.granted.bar = !!bar();
    // The network fallback (Google's service, a stand-in here) answers when
    // macOS has no position, reuses that answer, and never overrides a "no".
    LimaLocation.forgetFallback();
    Services.prefs.setStringPref("lima.location.fallbackURL", origin + "/fix");
    await scenario("fallback", stand(STATUS.authorizedWhenInUse));
    results.fallback.again = await page("locateBare()", 20000);
    results.fallback.againFallback = LimaLocation.lastFallback;
    results.fallback.barAfter = !!bar();
    // Settings → About → Diagnostics says how it went, in a line.
    results.fallback.diagnosis = LimaLocation.diagnostics();
    LimaLocation.forgetFallback();
    await scenario("fallbackDenied", stand(STATUS.denied));
    results.fallbackDenied.diagnosis = LimaLocation.diagnostics();
    LimaLocation.forgetFallback();
    Services.prefs.setBoolPref("lima.location.networkFallback", false);
    await scenario("fallbackOff", stand(STATUS.authorizedWhenInUse));
  } finally {
    Services.prefs.clearUserPref("lima.location.fallbackURL");
    Services.prefs.clearUserPref("lima.location.networkFallback");
    LimaLocation.forgetFallback();
    LimaLocation.mac = real.mac;
    LimaLocation.openSettings = real.open;
    LimaLocation.deviceStarting = real.starting;
    Services.prefs.clearUserPref("geo.timeout");
    Services.prefs.clearUserPref("geo.provider.network.debug.requestCache.enabled");
  }
  results.answerMs = LimaLocation.answerMs;
  return results;
});
"""

PANEL = COMMON + """
run(async () => {
  const button = document.getElementById("zen-site-data-icon-button");
  const shown = new Promise(resolve => window.addEventListener("LimaSitePanelShown", resolve, { once: true, capture: true }));
  button.click();
  await shown;
  await sleep(200);
  const panel = document.getElementById("lima-site-panel");
  const rows = [...panel.querySelectorAll(".lima-site-permission")].filter(visible)
    .map(row => row.dataset.permission + ":" + row.dataset.state);
  const hidden = new Promise(resolve => panel.addEventListener("popuphidden", resolve, { once: true }));
  panel.hidePopup();
  await hidden;
  return { rows };
});
"""

BLOCKED = COMMON + """
const { LOCATION_BAR } = ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs");
const [theme] = arguments;
run(async () => {
  if (theme) Services.prefs.setStringPref("lima.theme", theme);
  const box = gBrowser.getNotificationBox(browser);
  box.getNotificationWithValue(LOCATION_BAR)?.close();
  // What happens when you allow a site while macOS has location off for
  // Lima: Gecko marks the prompt "syssetting" and Lima's wrapper shows the bar.
  const prompt = ChromeUtils.importESModule("resource:///modules/PermissionUI.sys.mjs").PermissionUI.GeolocationPermissionPrompt.prototype;
  const fake = Object.create(prompt);
  Object.defineProperty(fake, "browser", { value: browser });
  fake.systemPermissionMsg = "syssetting";
  // The original allow() answers Gecko's request; there's none here.
  try { prompt.allow.call(fake); } catch {}
  const bar = await waitFor(() => box.getNotificationWithValue(LOCATION_BAR), "The macOS bar didn't show");
  await sleep(150);
  const texts = node => [String(node.messageText?.textContent ?? node.label).trim(),
    [...node.querySelectorAll("button, .notification-button"), ...(node.shadowRoot?.querySelectorAll("button") ?? [])]
      .map(button => button.label || button.textContent.trim()).filter(Boolean)];
  const [label, buttons] = texts(bar);
  if (!theme) bar.close();
  return { label, buttons };
});
"""


EXPECTED = {
    # name: (error code, the bar's opening words)
    "denied": (1, "macOS is blocking Lima's location."),
    "off": (2, "Location Services is off on this Mac."),
    "allowedNoFix": (2, "Lima couldn't find this Mac's location."),
    "notAsked": (2, "Lima is waiting for macOS to allow location."),
}


def scenario_problems(scenarios):
    problems = []
    for name, (code, words) in EXPECTED.items():
        got = scenarios.get(name, {})
        answer = got.get("answer", {})
        if answer.get("hung") or answer.get("error") != code or not answer.get("ms", 1e9) < 10000:
            problems.append(f"{name}: the page should get error {code} within 10 s: {answer}")
        bar = got.get("bar") or ["", []]
        if not bar[0].startswith(words) or "Open Location Settings" not in bar[1] or "Try Again" not in bar[1]:
            problems.append(f"{name}: Lima's bar should say {words!r} with Open Location Settings and Try Again: {bar}")
    if scenarios.get("openedSettings") != 1:
        problems.append(f"Open Location Settings should open Location Services: {scenarios.get('openedSettings')}")
    asked = scenarios.get("notAsked", {})
    if asked.get("requests") != 1 or not (asked.get("last") or {}).get("restarted") or asked.get("barAfterAllow"):
        problems.append(f"not yet asked: macOS's prompt once, then allowing restarts the provider and clears the bar: {asked}")
    for name in ("denied", "off", "allowedNoFix"):
        if scenarios.get(name, {}).get("requests"):
            problems.append(f"{name}: macOS has decided, so Lima shouldn't ask: {scenarios[name]}")
    granted = scenarios.get("granted", {})
    if abs(granted.get("answer", {}).get("latitude", 0) - 51.5007) > .01 or granted.get("answer", {}).get("ms", 1e9) > 10000:
        problems.append(f"granted: the page should get a position: {granted}")
    watch = granted.get("watch") or []
    if not watch or "position" not in watch or any(str(event).startswith("error") for event in watch) or granted.get("lastAnswer") or granted.get("bar"):
        problems.append(f"granted: a watching page gets positions and no stray error or bar: {granted}")
    fallback = scenarios.get("fallback", {})
    got = fallback.get("answer", {})
    if abs(got.get("latitude", 0) - 48.8584) > .01 or got.get("ms", 1e9) > 10000 or not (fallback.get("fallback") or {}).get("used") or fallback.get("bar"):
        problems.append(f"fallback: with no position from macOS, the page gets the network service's position within 10 s and no bar: {fallback}")
    again = fallback.get("again", {})
    if abs(again.get("latitude", 0) - 48.8584) > .01 or not (fallback.get("againFallback") or {}).get("reused"):
        problems.append(f"fallback: a second request reuses the answer instead of asking again: {fallback}")
    if len(FALLBACK_CALLS) != 1:
        problems.append(f"fallback: the network service should be asked exactly once: {FALLBACK_CALLS}")
    for call in FALLBACK_CALLS:
        if json.loads(call["body"] or "{}") != {"considerIp": True} or call["cookie"] or call["referer"]:
            problems.append(f"fallback: only {{considerIp: true}}, no cookies or referrer: {call}")
    diagnosis = fallback.get("diagnosis") or {}
    if diagnosis.get("state") != "ok" or "answered last time" not in diagnosis.get("detail", ""):
        problems.append(f"diagnostics: after the fallback answered, Diagnostics says so: {diagnosis}")
    denied_diagnosis = scenarios.get("fallbackDenied", {}).get("diagnosis") or {}
    if denied_diagnosis.get("state") != "bad" or "Location Services" not in denied_diagnosis.get("detail", ""):
        problems.append(f"diagnostics: with macOS blocking Lima, Diagnostics says where to allow it: {denied_diagnosis}")
    denied = scenarios.get("fallbackDenied", {})
    if denied.get("answer", {}).get("error") != 1 or (denied.get("fallback") or {}).get("used"):
        problems.append(f"fallbackDenied: macOS's no stays a no: {denied}")
    off = scenarios.get("fallbackOff", {})
    if off.get("answer", {}).get("error") != 2 or off.get("fallback"):
        problems.append(f"fallbackOff: with the switch off, no fallback: {off}")
    return problems


# Today's Use My Location: asked of macOS itself, and always answered.
TODAY = """
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaLocation } = ChromeUtils.importESModule("resource://lima/LimaLocation.sys.mjs");
  const { LimaToday } = ChromeUtils.importESModule("resource://lima/LimaToday.sys.mjs");
  const real = LimaLocation.mac, position = LimaLocation.position, place = "lima.today.place", out = {};
  const mac = (status, more = {}) => ({ asked: 0, running: 0, status() { return status; }, servicesEnabled: () => true, position: () => null,
    request() { this.asked++; status = this.answer ?? status; }, startUpdating() { this.running++; }, stopUpdating() { this.running--; }, ...more });
  LimaLocation.position = options => position.call(LimaLocation, { promptMs: 600, fixMs: 600, stepMs: 50, ...options });
  try {
    for (const [name, stand] of Object.entries({
      off: mac(2, { servicesEnabled: () => false }), denied: mac(2), unanswered: mac(0), allowedNow: mac(0, { answer: 3, position: () => ({ latitude: 51.50071, longitude: -0.12463 }) }),
      noFix: mac(3), granted: mac(3, { position: () => ({ latitude: 48.85837, longitude: 2.29448 }) }) })) {
      Services.prefs.clearUserPref(place);
      LimaLocation.mac = stand;
      const began = Date.now();
      const answer = await LimaToday.handle("todayLocate", {}, { win: window });
      out[name] = { ...answer, ms: Date.now() - began, asked: stand.asked, running: stand.running, place: JSON.parse(Services.prefs.getStringPref(place, "null")) };
    }
  } finally { LimaLocation.mac = real; LimaLocation.position = position; Services.prefs.clearUserPref(place); }
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def today_problems(today):
    problems = []
    for name, words, settings in (("off", "Location Services is off", True), ("denied", "blocking Lima", True), ("unanswered", "waiting for your answer", False), ("noFix", "couldn't find this Mac", False)):
        got = today.get(name, {})
        if got.get("located") is not False or words not in got.get("message", "") or got.get("settings") != settings or got.get("place") or got.get("ms", 1e9) > 5000:
            problems.append(f"Today, {name}: says why and keeps no place: {got}")
    for name, place in (("allowedNow", (51.5, -0.12)), ("granted", (48.86, 2.29))):
        got = today.get(name, {})
        kept = got.get("place") or {}
        if got.get("located") is not True or (kept.get("latitude"), kept.get("longitude")) != place:
            problems.append(f"Today, {name}: keeps the place, rounded to about a kilometre: {got}")
    if today.get("unanswered", {}).get("asked") != 1 or today.get("granted", {}).get("asked") or any(got.get("running") for got in today.values()):
        problems.append(f"Today: asks macOS only when it hasn't decided, and stops locating after: {today}")
    return problems


def entitlements(app):
    problems, found = [], {}
    for relative in ("Contents/MacOS/lima", "Contents/MacOS/zen"):
        path = Path(app) / relative
        if not path.exists():
            continue
        out = subprocess.run(["codesign", "-d", "--entitlements", "-", "--xml", str(path)], capture_output=True)
        start = out.stdout.find(b"<?xml")
        granted = plistlib.loads(out.stdout[start:]) if start >= 0 else {}
        found[relative] = granted.get(ENTITLEMENT)
        if granted.get(ENTITLEMENT) is not True:
            problems.append(f"{relative} isn't signed with {ENTITLEMENT}")
    if len(found) < 2:
        problems.append(f"expected the launcher and the engine, found {sorted(found)}")
    with open(Path(app) / "Contents/Info.plist", "rb") as handle:
        info = plistlib.load(handle)
    for key in ("NSLocationUsageDescription", "NSLocationWhenInUseUsageDescription"):
        if not str(info.get(key, "")).strip():
            problems.append(f"Info.plist has no {key}")
    return found, problems


def main(app, shots=None):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
    signed, problems = entitlements(app)
    with tempfile.TemporaryDirectory(prefix="lima-location-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            setup = check(chrome(lima, SETUP, [origin]), "setup")
            use_new_tab(lima)
            navigate(lima, origin + "/")
            position = run_script(lima.send, "content",
                                  "const done = arguments[arguments.length - 1]; (async () => {"
                                  # On a busy Mac the page's script may not have run yet.
                                  " for (let i = 0; i < 100 && typeof window.wrappedJSObject.locate !== 'function'; i++) await new Promise(r => setTimeout(r, 100));"
                                  " if (typeof window.wrappedJSObject.locate !== 'function') return { error: `no page helper on ${location.href}` };"
                                  " return await window.wrappedJSObject.locate(); })().then(done, error => done({ error: String(error) }));")
            ask = check(chrome(lima, ASK), "asking macOS")
            scenarios = check(chrome(lima, SCENARIOS, [origin]), "answering within 10 s")
            problems += today_problems(check(chrome(lima, TODAY), "Today's location"))
            panel = check(chrome(lima, PANEL), "site panel")
            blocked = check(chrome(lima, BLOCKED, [None]), "macOS bar")
            if shots:
                for theme in ("light", "dark"):
                    check(chrome(lima, BLOCKED, [theme]), "bar screenshot")
                    screenshot(lima, shots, f"location-blocked-{theme}")
            result = {"signed": signed, "setup": setup, "position": position, "ask": ask, "scenarios": scenarios, "panel": panel, "blocked": blocked}
            first = ask["first"] if isinstance(ask["first"], dict) else {}
            if not (first.get("asked") and first.get("restarted") and ask["restarted"] == 1 and ask["requests"] == 1):
                problems.append(f"Lima should ask macOS once when it hasn't decided, then restart Gecko's provider: {ask}")
            if ask["again"].get("asked"):
                problems.append(f"once macOS has decided, Lima shouldn't ask again: {ask['again']}")
            if ask["classFound"] is not True:
                problems.append(f"Core Location's CLLocationManager isn't reachable from Lima: {ask['classFound']}")
            if ask["applies"]:
                problems.append("a test run must never raise macOS's real location prompt")
            if not (setup["corelocation"] and setup["defaultCorelocation"]):
                problems.append(f"Gecko should use Core Location: {setup}")
            if not setup["hooked"]:
                problems.append("Lima's macOS-blocking hook isn't on the location prompt")
            if abs(position.get("latitude", 0) - 51.5007) > .01:
                problems.append(f"the allowed site got no position: {position}")
            if not any(row.startswith("geo:") for row in panel["rows"]):
                problems.append(f"the site panel doesn't list Location: {panel['rows']}")
            if not blocked["label"].startswith("macOS is blocking Lima's location.") or "Open Location Settings" not in blocked["buttons"] \
                    or "Try Again" not in blocked["buttons"]:
                problems.append(f"the macOS bar: {blocked}")
            problems += scenario_problems(scenarios)
            print(json.dumps(result, indent=1))
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Lima is signed for location, uses Core Location, gives allowed sites a position, lists Location in the site panel, and says when macOS blocks it.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
