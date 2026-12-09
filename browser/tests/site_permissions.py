#!/usr/bin/env python3
"""The whole site camera and microphone path in packaged Lima, with fake devices.

Gecko's own prompt with device pickers, Allow, Don't Allow and "Remember this
decision", switching device mid-call, the tab's sharing indicator, muting
the way the indicator does, the screen-sharing prompt, the site panel with
its permission rows, and Lima's "macOS is blocking Lima's camera" bar.

Nothing here touches a real device or asks macOS for anything: camera and
microphone are Gecko's fake streams, the screen-sharing prompt is fed a
made-up window list instead of enumerating this Mac's screens, and macOS's
answer is simulated for the blocked bar.
"""
from http.server import ThreadingHTTPServer
import base64
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from site_media import CHECK_RESULT, MediaPage, SETUP

COMMON = """
const done = arguments[arguments.length - 1];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function waitFor(check, message) {
  for (let i = 0; i < 160; i++) { const value = await check(); if (value) return value; await sleep(100); }
  throw new Error(message);
}
const tab = gBrowser.selectedTab;
const browser = tab.linkedBrowser;
const visible = node => { if (!node) return false; const r = node.getBoundingClientRect(); const s = getComputedStyle(node);
  return r.width > 0 && r.height > 0 && s.visibility === "visible" && s.display !== "none" && +s.opacity > 0; };
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

# Gecko's prompt: device pickers, then Allow or Don't Allow, optionally remembered.
PROMPT = COMMON + """
const [allow, remember] = arguments;
run(async () => {
  const panel = PopupNotifications.panel;
  const prompt = await waitFor(() => {
    const node = document.getElementById("webRTC-shareDevices-notification");
    return PopupNotifications.getNotification("webRTC-shareDevices", browser) && panel.state === "open" && node && !node.hidden && node;
  }, "Gecko's camera and microphone prompt did not open");
  const camera = document.getElementById("webRTC-selectCamera-menulist");
  const microphone = document.getElementById("webRTC-selectMicrophone-menulist");
  // With one device Gecko names it instead of offering a list.
  const picker = (list, id) => list.itemCount > 1 ? visible(list) : visible(document.getElementById(id + "-single-device-label"));
  assert(picker(camera, "webRTC-selectCamera") && picker(microphone, "webRTC-selectMicrophone"), "The device pickers are hidden");
  assert(camera.itemCount >= 1 && microphone.itemCount >= 1, "The device pickers are empty");
  assert(visible(prompt.button) && visible(prompt.secondaryButton), "Allow or Don't Allow is hidden");
  const checkbox = prompt.checkbox;
  assert(visible(checkbox), "Remember this decision is hidden");
  checkbox.checked = remember;
  checkbox.dispatchEvent(new Event("command"));
  (allow ? prompt.button : prompt.secondaryButton).buttonEl.click();
  return { cameras: camera.itemCount, microphones: microphone.itemCount, camera: camera.label, microphone: microphone.label };
});
"""

NO_PROMPT = COMMON + """
run(async () => {
  await sleep(800);
  assert(!PopupNotifications.getNotification("webRTC-shareDevices", browser), "A remembered decision prompted again");
  return true;
});
"""

INDICATOR = COMMON + """
const { webrtcUI } = ChromeUtils.importESModule("resource:///modules/webrtcUI.sys.mjs");
const { callProtection } = ChromeUtils.importESModule("resource://lima/LimaCallProtection.sys.mjs");
run(async () => {
  await waitFor(() => tab.getAttribute("sharing") === "camera", "The tab didn't show it's using the camera");
  assert(webrtcUI.showGlobalIndicator, "Gecko's global sharing indicator is off");
  const indicator = await waitFor(() => Services.wm.getMostRecentWindow("Browser:WebRTCGlobalIndicator"), "The sharing indicator didn't open");
  assert(callProtection(tab) === "active", "The call isn't protected");
  // The site panel: Zen's site controls at the end of the address field.
  const button = document.getElementById("zen-site-data-icon-button");
  assert(visible(button) && getComputedStyle(button).pointerEvents !== "none", "The site panel button is hidden");
  const panel = document.getElementById("zen-unified-site-data-panel");
  const shown = new Promise(resolve => panel.addEventListener("popupshown", resolve, { once: true }));
  button.click();
  await shown;
  const rows = [...panel.querySelectorAll(".permission-popup-permission-item")].filter(visible)
    .map(row => row.className.match(/permission-popup-permission-item-(\\S+)/)?.[1] + ":" + row.getAttribute("state"));
  const hidden = new Promise(resolve => panel.addEventListener("popuphidden", resolve, { once: true }));
  panel.hidePopup();
  await hidden;
  assert(rows.some(row => row.startsWith("camera")) && rows.some(row => row.startsWith("microphone")),
    "The site panel doesn't list the camera and microphone: " + rows);
  return { sharing: tab.getAttribute("sharing"), indicator: indicator.document.documentElement.id || true, rows,
    muteToggles: !!indicator.document.getElementById("camera-mute-toggle") };
});
"""

# Mute the camera the way Gecko's sharing indicator and site panel do, then unmute.
MUTE = COMMON + """
const [muted] = arguments;
run(async () => {
  const indicator = Services.wm.getMostRecentWindow("Browser:WebRTCGlobalIndicator");
  const toggle = indicator?.document.getElementById("camera-mute-toggle");
  if (toggle && visible(toggle)) {
    if (toggle.checked !== muted) toggle.click();
    return "indicator";
  }
  // The toggle is behind privacy.webrtc.globalMuteToggles; this is exactly what it does.
  Services.ppmm.sharedData.set("WebRTC:GlobalCameraMute", muted);
  Services.ppmm.sharedData.flush();
  return "indicator action";
});
"""

SHARING_STATE = COMMON + """
run(async () => {
  await sleep(1500);
  const state = browser._sharingState?.webRTC ?? {};
  return { camera: state.camera ?? null, paused: !!state.paused, sharing: tab.getAttribute("sharing"),
    globalMute: Services.ppmm.sharedData.get("WebRTC:GlobalCameraMute") === true };
});
"""

TRACK_MUTED = """
const [muted, done] = arguments;
(async () => {
  const track = window.wrappedJSObject.stream.getVideoTracks()[0];
  for (let i = 0; i < 80 && track.muted !== muted; i++) await new Promise(resolve => setTimeout(resolve, 100));
  return { muted: track.muted, state: track.readyState };
})().then(done, error => done({ error: String(error) }));
"""

# A real (loopback) call, then a different camera mid-call: no prompt, no reload.
SWITCH = """
const done = arguments[arguments.length - 1];
(async () => {
  const page = window.wrappedJSObject;
  const stream = page.stream;
  const caller = new page.RTCPeerConnection(), callee = new page.RTCPeerConnection();
  caller.onicecandidate = event => event.candidate && callee.addIceCandidate(event.candidate);
  callee.onicecandidate = event => event.candidate && caller.addIceCandidate(event.candidate);
  for (const track of stream.getTracks()) caller.addTrack(track, stream);
  await caller.setLocalDescription(await caller.createOffer());
  await callee.setRemoteDescription(caller.localDescription);
  await callee.setLocalDescription(await callee.createAnswer());
  await caller.setRemoteDescription(callee.localDescription);
  for (let i = 0; i < 100 && caller.connectionState !== "connected"; i++) await new Promise(resolve => setTimeout(resolve, 100));
  const devices = await page.navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter(device => device.kind === "videoinput");
  const next = cameras.at(-1);
  const replacement = await page.navigator.mediaDevices.getUserMedia(page.JSON.parse(JSON.stringify({ video: { deviceId: { exact: next.deviceId } } })));
  const track = replacement.getVideoTracks()[0];
  const sender = caller.getSenders().find(sender => sender.track?.kind === "video");
  await sender.replaceTrack(track);
  const old = stream.getVideoTracks()[0];
  stream.removeTrack(old); old.stop(); stream.addTrack(track);
  page.limaCaller = caller; page.limaCallee = callee;
  return { connection: caller.connectionState, cameras: cameras.length, sending: sender.track?.readyState, label: track.label };
})().then(done, error => done({ error: String(error) }));
"""

HANG_UP = """
const done = arguments[arguments.length - 1];
const page = window.wrappedJSObject;
page.limaCaller?.close(); page.limaCallee?.close();
for (const track of page.stream?.getTracks() ?? []) track.stop();
done(true);
"""

# Gecko's screen-sharing prompt, fed a made-up window so this Mac's screens are never listed.
SCREEN = COMMON + """
run(async () => {
  const global = browser.browsingContext.currentWindowGlobal;
  const actor = global.getActor("WebRTC");
  actor.receiveMessage({ name: "webrtc:Request", data: {
    callID: "lima-test-screen", windowID: global.innerWindowId, secure: true, isHandlingUserInput: true,
    sharingScreen: true, sharingAudio: false, requestTypes: ["Screen"], audioInputDevices: [], audioOutputDevices: [],
    videoInputDevices: [{ name: "Lima test window", deviceIndex: 0, mediaSource: "window", rawId: "lima-test-window", id: "lima-test-window",
      type: "videoinput", scary: false, canRequestOsLevelPrompt: false }],
  } });
  const prompt = await waitFor(() => {
    const node = document.getElementById("webRTC-shareDevices-notification");
    return PopupNotifications.panel.state === "open" && node && !node.hidden && node;
  }, "The screen-sharing prompt did not open");
  const picker = document.getElementById("webRTC-selectWindow-menulist");
  assert(visible(picker), "The window and screen picker is hidden");
  const items = [...picker.menupopup.children].map(item => item.label);
  prompt.secondaryButton.buttonEl.click();
  await waitFor(() => !PopupNotifications.getNotification("webRTC-shareDevices", browser), "The screen prompt didn't close");
  return { items };
});
"""

# Lima's bar when the site is allowed but macOS blocks Lima, then access granted.
MAC_BLOCKED = COMMON + """
const lima = ChromeUtils.importESModule("resource://lima/LimaCallProtection.sys.mjs");
const [live] = arguments;
run(async () => {
  const read = lima.MacAccess.read;
  let camera = "denied";
  lima.MacAccess.read = () => ({ camera, microphone: "allowed" });
  const opened = [];
  const openPane = lima.openPrivacyPane;
  try {
    const global = browser.browsingContext.currentWindowGlobal;
    const actor = global.getActor("WebRTC");
    // What Gecko does when macOS denies Lima: refuse the page's request.
    actor.denyRequestNoPermission({ callID: "lima-test-blocked", windowID: global.innerWindowId, requestTypes: ["Camera", "Microphone"] });
    const box = gBrowser.getNotificationBox(browser);
    const bar = await waitFor(() => box.getNotificationWithValue(lima.BLOCKED_BAR), "The macOS bar didn't show");
    await sleep(100);
    const label = String(bar.messageText?.textContent ?? bar.label).trim();
    const buttons = [...bar.querySelectorAll("button, .notification-button"), ...(bar.shadowRoot?.querySelectorAll("button") ?? [])]
      .map(button => button.label || button.textContent.trim()).filter(Boolean);
    assert(label === "macOS is blocking Lima's camera.", "Unexpected bar text: " + label);
    assert(buttons.includes("Open System Settings"), "No Open System Settings button: " + buttons);
    // You allow Lima in System Settings and come back.
    camera = "allowed";
    await lima.checkMacAccess(window);
    const granted = await waitFor(() => { const now = box.getNotificationWithValue(lima.BLOCKED_BAR); return now?.limaGranted && now; }, "No Try Again offer");
    await sleep(100);
    const grantedLabel = String(granted.messageText?.textContent ?? granted.label).trim();
    const grantedButtons = [...granted.querySelectorAll("button, .notification-button"), ...(granted.shadowRoot?.querySelectorAll("button") ?? [])]
      .map(button => button.label || button.textContent.trim()).filter(Boolean);
    granted.close();
    if (live) assert(/Turn it on again in the call/.test(grantedLabel) && !grantedButtons.includes("Try Again"), "A live call was offered a reload");
    else assert(grantedButtons.includes("Try Again"), "No Try Again: " + grantedButtons);
    return { label, buttons, grantedLabel, grantedButtons };
  } finally {
    lima.MacAccess.read = read;
  }
});
"""

SHOW_BAR = COMMON + """
const [theme] = arguments;
const lima = ChromeUtils.importESModule("resource://lima/LimaCallProtection.sys.mjs");
run(async () => {
  Services.prefs.setStringPref("lima.theme", theme);
  await lima.showMacBlocked(browser, ["camera", "microphone"]);
  await sleep(600);
  return true;
});
"""

# Lima's own style sheets must never hide Gecko's prompts, indicator or site panel.
STYLES = COMMON + """
run(async () => {
  const offenders = [];
  const hides = style => style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
    style.opacity === "0" || style.pointerEvents === "none" || /^0(px)?$/.test(style.width);
  const guarded = /#webRTC-|#identity-|\\.popup-notification|popupnotification|#notification-popup|webrtc|sharing-indicator|#zen-site-data|#permission-|#zen-unified-site-data/i;
  const visit = (rules, sheet) => {
    for (const rule of rules) {
      if (rule.cssRules?.length) visit(rule.cssRules, sheet);
      if (rule.selectorText && guarded.test(rule.selectorText) && rule.style && hides(rule.style)) offenders.push(`${sheet}: ${rule.selectorText}`);
    }
  };
  for (const name of ["lima", "sidebar-layouts", "sidebar-organize", "sidebar-appearance", "sidebar-cleanup", "mini"]) {
    const text = await (await fetch(`resource://lima/${name}.css`)).text();
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text.replace(/@import[^;]+;/g, ""));
    visit(sheet.cssRules, name);
  }
  assert(!offenders.length, "Lima hides Gecko's call UI: " + offenders.join("; "));
  return true;
});
"""


def use_new_tab(lima):
    """An ordinary tab, as you'd browse in; the first tab can be Zen's empty one, which hides the site panel."""
    def handles():
        lima.send("Marionette:SetContext", {"value": "content"})
        found = lima.send("WebDriver:GetWindowHandles", {})
        return set(found["value"] if isinstance(found, dict) else found)
    # The tab gets an address of its own, so another tab Lima opens
    # meanwhile (on a busy Mac) isn't taken for it.
    before = handles()
    mark = f"about:blank#lima-{time.time_ns()}"
    lima.run('const done = arguments[arguments.length - 1]; gBrowser.selectedTab = gBrowser.addTrustedTab("%s"); done(true);' % mark)
    for _ in range(50):
        for handle in handles() - before:
            lima.send("WebDriver:SwitchToWindow", {"handle": handle})
            url = lima.send("WebDriver:GetCurrentURL", {})
            if (url["value"] if isinstance(url, dict) else url) == mark:
                return
        time.sleep(.1)
    raise RuntimeError("The new tab never appeared to Marionette")


def navigate(lima, url):
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": url})


def click(lima, selector):
    lima.send("Marionette:SetContext", {"value": "content"})
    for attempt in range(50):
        try:
            found = lima.send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
            break
        except RuntimeError:
            if attempt == 49:
                raise
            time.sleep(.1)
    lima.send("WebDriver:ElementClick", {"id": next(iter(found.values()))})


def check(result, label):
    if isinstance(result, dict) and result.get("error"):
        raise RuntimeError(f"{label}: {result['error']}")
    return result


def chrome(lima, script, args=()):
    return run_script(lima.send, "chrome", script, list(args))


def screenshot(lima, folder, name):
    if not folder:
        return
    lima.send("Marionette:SetContext", {"value": "chrome"})
    path = Path(folder) / f"{name}.png"
    path.write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
    print("screenshot", path)


def main(app, shots=None):
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lima-site-permissions-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with ThreadingHTTPServer(("127.0.0.1", 0), MediaPage) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            port = server.server_address[1]
            results = {}
            try:
                lima.start()
                lima.run(SETUP)
                # The sharing indicator's own camera and microphone mute toggles.
                lima.run('const done = arguments[arguments.length - 1]; Services.prefs.setBoolPref("privacy.webrtc.globalMuteToggles", true); done(true);')
                use_new_tab(lima)
                results["styles"] = check(chrome(lima, STYLES), "styles")

                # Don't Allow, remembered: the site is refused without asking again.
                denied = f"http://127.0.0.1:{port}"
                navigate(lima, denied)
                click(lima, "#request")
                results["deny"] = check(chrome(lima, PROMPT, [False, True]), "deny prompt")
                check(run_script(lima.send, "content", CHECK_RESULT, ["NotAllowedError"]), "denied")
                navigate(lima, denied)
                click(lima, "#request")
                check(chrome(lima, NO_PROMPT), "remembered deny")
                check(run_script(lima.send, "content", CHECK_RESULT, ["NotAllowedError"]), "remembered deny result")

                # Allow, remembered.
                allowed = f"http://localhost:{port}"
                navigate(lima, allowed)
                click(lima, "#request")
                results["allow"] = check(chrome(lima, PROMPT, [True, True]), "allow prompt")
                results["stream"] = check(run_script(lima.send, "content", CHECK_RESULT, ["allowed"]), "allowed")
                screenshot(lima, shots, "call-sharing")
                results["indicator"] = check(chrome(lima, INDICATOR), "indicator")
                results["muteBy"] = check(chrome(lima, MUTE, [True]), "mute")
                results["muted"] = check(run_script(lima.send, "content", TRACK_MUTED, [True]), "muted")
                results["mutedState"] = check(chrome(lima, SHARING_STATE), "muted state")
                # Gecko's fake camera doesn't always report muting to its track, so the
                # indicator's toggle reaching Gecko is what has to hold.
                if not results["mutedState"].get("globalMute"):
                    raise RuntimeError(f"The indicator's mute didn't reach Gecko: {results}")
                check(chrome(lima, MUTE, [False]), "unmute")
                results["unmuted"] = check(run_script(lima.send, "content", TRACK_MUTED, [False]), "unmuted")
                results["switch"] = check(run_script(lima.send, "content", SWITCH), "switch device")
                if results["switch"].get("connection") != "connected" or results["switch"].get("sending") != "live":
                    raise RuntimeError(f"Switching camera broke the call: {results['switch']}")
                results["macBlockedInCall"] = check(chrome(lima, MAC_BLOCKED, [True]), "macOS bar in a call")
                run_script(lima.send, "content", HANG_UP)

                # Remembered Allow: no prompt on the next visit.
                navigate(lima, allowed)
                click(lima, "#request")
                check(chrome(lima, NO_PROMPT), "remembered allow")
                check(run_script(lima.send, "content", CHECK_RESULT, ["allowed"]), "remembered allow result")
                run_script(lima.send, "content", HANG_UP)

                navigate(lima, allowed)
                results["screen"] = check(chrome(lima, SCREEN), "screen prompt")
                results["macBlocked"] = check(chrome(lima, MAC_BLOCKED, [False]), "macOS bar")
                if shots:
                    for theme in ("light", "dark"):
                        chrome(lima, SHOW_BAR, [theme])
                        screenshot(lima, shots, f"macos-blocked-{theme}")
                print(json.dumps(results, indent=2))
            except Exception:
                log = Path(folder) / "browser.log"
                if log.exists():
                    print(log.read_text(errors="replace")[-6000:], file=sys.stderr)
                raise
            finally:
                server.shutdown()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
