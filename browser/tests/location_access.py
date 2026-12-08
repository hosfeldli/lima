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
   with Open System Settings; coming back offers Try Again.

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

from lima_fixture import Lima, run_script
from site_permissions import COMMON, check, chrome, navigate, screenshot, use_new_tab

ENTITLEMENT = "com.apple.security.personal-information.location"
PAGE = b"""<!doctype html><meta charset="utf-8"><title>Where am I</title>
<p id="status">Ready.</p>
<script>
window.locate = () => new Promise(resolve => navigator.geolocation.getCurrentPosition(
  position => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
  error => resolve({ error: error.code }), { timeout: 15000 }));
</script>"""


class Page(BaseHTTPRequestHandler):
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

PANEL = COMMON + """
run(async () => {
  const button = document.getElementById("zen-site-data-icon-button");
  const panel = document.getElementById("zen-unified-site-data-panel");
  const shown = new Promise(resolve => panel.addEventListener("popupshown", resolve, { once: true }));
  button.click();
  await shown;
  await sleep(200);
  const rows = [...panel.querySelectorAll(".permission-popup-permission-item")].filter(visible)
    .map(row => row.className.match(/permission-popup-permission-item-(\\S+)/)?.[1] + ":" + row.getAttribute("state"));
  const hidden = new Promise(resolve => panel.addEventListener("popuphidden", resolve, { once: true }));
  panel.hidePopup();
  await hidden;
  return { rows };
});
"""

BLOCKED = COMMON + """
const lima = ChromeUtils.importESModule("resource://lima/LimaCallProtection.sys.mjs");
const [theme] = arguments;
run(async () => {
  if (theme) Services.prefs.setStringPref("lima.theme", theme);
  const box = gBrowser.getNotificationBox(browser);
  box.getNotificationWithValue(lima.BLOCKED_BAR)?.close();
  // What happens when you allow a site while macOS has location off for
  // Lima: Gecko marks the prompt "syssetting" and Lima's wrapper shows the bar.
  const prompt = ChromeUtils.importESModule("resource:///modules/PermissionUI.sys.mjs").PermissionUI.GeolocationPermissionPrompt.prototype;
  const fake = Object.create(prompt);
  Object.defineProperty(fake, "browser", { value: browser });
  fake.systemPermissionMsg = "syssetting";
  // The original allow() answers Gecko's request; there's none here.
  try { prompt.allow.call(fake); } catch {}
  const bar = await waitFor(() => box.getNotificationWithValue(lima.BLOCKED_BAR), "The macOS bar didn't show");
  await sleep(150);
  const texts = node => [String(node.messageText?.textContent ?? node.label).trim(),
    [...node.querySelectorAll("button, .notification-button"), ...(node.shadowRoot?.querySelectorAll("button") ?? [])]
      .map(button => button.label || button.textContent.trim()).filter(Boolean)];
  const [label, buttons] = texts(bar);
  if (theme) return { label, buttons };
  await lima.checkMacAccess(window);
  const again = await waitFor(() => { const now = box.getNotificationWithValue(lima.BLOCKED_BAR); return now?.limaOffered && now; }, "No Try Again offer");
  await sleep(150);
  const [againLabel, againButtons] = texts(again);
  again.close();
  return { label, buttons, againLabel, againButtons };
});
"""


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
            panel = check(chrome(lima, PANEL), "site panel")
            blocked = check(chrome(lima, BLOCKED, [None]), "macOS bar")
            if shots:
                for theme in ("light", "dark"):
                    check(chrome(lima, BLOCKED, [theme]), "bar screenshot")
                    screenshot(lima, shots, f"location-blocked-{theme}")
            result = {"signed": signed, "setup": setup, "position": position, "ask": ask, "panel": panel, "blocked": blocked}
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
            if blocked["label"] != "macOS is blocking Lima's location." or "Open System Settings" not in blocked["buttons"]:
                problems.append(f"the macOS bar: {blocked}")
            if "Try Again" not in blocked["againButtons"]:
                problems.append(f"coming back should offer Try Again: {blocked}")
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
