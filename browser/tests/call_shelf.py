#!/usr/bin/env python3
"""The call shelf, with a real Gecko camera and microphone call: a pill at
the bottom of the sidebar while the call is in a tab you aren't on, mute
and camera buttons that change what the page captures, Clear All keeping
the call and saying so, and the pill going when you go to the call.

  python3 browser/tests/call_shelf.py build/Lima.app [screenshot-dir]
"""
import base64
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima, run_script
from site_media import CHECK_RESULT, MediaPage, PROMPT, SETUP

OPEN = """
const done = arguments[arguments.length - 1];
const tab = gBrowser.addTrustedTab("about:blank");
tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
gBrowser.selectedTab = tab;
done(true);
"""

COMMON = """
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const { liveCalls } = ChromeUtils.importESModule("resource://lima/LimaSidebarCalls.sys.mjs");
const call = () => liveCalls(window)[0]?.tab;
async function until(test, message) {
  for (let i = 0; i < 100; i++) { const value = test(); if (value) return value; await wait(50); }
  throw new Error(message);
}
const pill = () => [...document.querySelectorAll("#lima-call-shelf .lima-call-pill")].find(node => !node.hidden && !node.limaLeaving);
// The page's WebRTC actor, recording what the buttons ask of it. (Gecko's
// fake capture devices, which the test uses, ignore mute; real ones mute.)
const sent = tab => {
  const actor = tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("WebRTC");
  if (!actor.limaSent) {
    actor.limaSent = [];
    const real = actor.sendAsyncMessage.bind(actor);
    actor.sendAsyncMessage = (name, data) => { actor.limaSent.push(name); return real(name, data); };
  }
  return actor.limaSent;
};
const run = task => task().then(done, error => done({ error: String(error), stack: error.stack }));
"""

AWAY = COMMON + """
run(async () => {
  const tab = await until(call, "Gecko has no live call");
  const shownWhileOn = !!pill();
  const other = gBrowser.addTrustedTab("about:blank");
  other.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  gBrowser.selectedTab = other;
  const shown = await until(pill, "No pill while the call is in another tab");
  await wait(700);
  return { shownWhileOn, name: shown.querySelector(".lima-call-name").textContent, state: shown.querySelector(".lima-call-state").textContent,
    mic: shown.querySelector('[data-device="microphone"]').getAttribute("aria-pressed"), inDock: !!shown.closest("#lima-dock") };
});
"""

MUTE = COMMON + """
run(async () => {
  const tab = liveCalls(window)[0].tab;
  const messages = sent(tab);
  pill().querySelector('[data-device="microphone"]').click();
  await until(() => liveCalls(window)[0]?.microphone === "off", "The mute button didn't mute");
  const muted = { state: pill().querySelector(".lima-call-state").textContent, pressed: pill().querySelector('[data-device="microphone"]').getAttribute("aria-pressed") };
  pill().querySelector('[data-device="camera"]').click();
  await until(() => liveCalls(window)[0]?.camera === "off", "The camera button didn't turn the camera off");
  await wait(800);
  return { muted, cameraOff: pill().querySelector(".lima-call-state").textContent, messages: [...messages] };
});
"""

UNMUTE = COMMON + """
run(async () => {
  const tab = liveCalls(window)[0].tab;
  pill().querySelector('[data-device="microphone"]').click();
  pill().querySelector('[data-device="camera"]').click();
  await until(() => liveCalls(window)[0]?.microphone === "on" && liveCalls(window)[0]?.camera === "on", "Unmuting didn't come back");
  await wait(800);
  return { state: pill().querySelector(".lima-call-state").textContent, messages: [...sent(tab)] };
});
"""


CLEAR = COMMON + """
run(async () => {
  const tab = call();
  for (const name of ["a", "b", "c"]) {
    const extra = gBrowser.addTrustedTab("https://example.com/" + name, { createLazyBrowser: true, inBackground: true });
    extra.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  }
  await wait(300);
  document.querySelector(".lima-tabs-bar-clear").click();
  const toast = await until(() => document.querySelector("#lima-action-notice .lima-toast-undo")?.closest(".lima-toast"), "No Clear All toast");
  await wait(400);
  return { toast: toast.querySelector(".lima-toast-copy").textContent, callOpen: tab.isConnected && !tab.closing, pill: !!pill() };
});
"""

GO = COMMON + """
run(async () => {
  const tab = call();
  pill().querySelector(".lima-call-open").click();
  await until(() => gBrowser.selectedTab === tab, "The pill didn't go to the call");
  await until(() => !pill(), "The pill stayed while you're on the call");
  await wait(500);
  return { selected: true, left: document.querySelectorAll("#lima-call-shelf .lima-call-pill").length };
});
"""


def shoot(lima, folder, name):
    if folder:
        shot = lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
        (Path(folder) / f"{name}.png").write_bytes(base64.b64decode(shot))


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-call-shelf-", dir="/tmp") as directory, \
            ThreadingHTTPServer(("127.0.0.1", 0), MediaPage) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        lima = Lima(app, Path(directory))
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            if lima.run(SETUP) is not True:
                raise RuntimeError("Could not configure fake media")
            send("Marionette:SetContext", {"value": "content"})
            handles = lambda: set(value if isinstance((value := send("WebDriver:GetWindowHandles", {})), list) else value.get("value", []))
            known = handles()
            lima.run(OPEN)
            send("Marionette:SetContext", {"value": "content"})
            send("WebDriver:SwitchToWindow", {"handle": (handles() - known).pop()})
            origin = f"http://127.0.0.1:{server.server_port}"
            send("WebDriver:Navigate", {"url": origin})
            for attempt in range(40):
                try:
                    button = send("WebDriver:FindElement", {"using": "css selector", "value": "#request"})["value"]
                    break
                except RuntimeError:
                    # The page may still be loading in its new tab.
                    if attempt == 39:
                        raise
                    time.sleep(.25)
                    if attempt % 8 == 7:
                        send("WebDriver:Navigate", {"url": origin})
            send("WebDriver:ElementClick", {"id": next(iter(button.values()))})
            if run_script(send, "chrome", PROMPT, [True]) != {"origin": origin}:
                raise RuntimeError("Expected the site permission prompt")
            if run_script(send, "content", CHECK_RESULT, ["allowed"]).get("result") != "allowed":
                raise RuntimeError("The call didn't start")
            # A call connects to someone (a peer connection) and lasts (the test
            # page would stop its capture after 20 seconds).
            run_script(send, "content", "const done = arguments[arguments.length - 1]; window.wrappedJSObject.eval('clearTimeout(timer); window.peer = new RTCPeerConnection()'); done(true);")
            results = {}
            for step, script in (("away", AWAY), ("mute", MUTE), ("unmute", UNMUTE), ("clear", CLEAR), ("go", GO)):
                results[step] = lima.run(script)
                if isinstance(results[step], dict) and results[step].get("error"):
                    raise RuntimeError(f"{step}: {results[step]}")
                shoot(lima, shots, f"call-shelf-{step}")
            away, mute, clear, go = (results[name] for name in ("away", "mute", "clear", "go"))
            problems = []
            if away["shownWhileOn"] or away["name"] != "127.0.0.1" or away["state"] != "Mic on · Camera on" or away["mic"] != "false" or not away["inDock"]:
                problems.append(f"pill: {away}")
            if mute["muted"] != {"state": "Muted · Camera on", "pressed": "true"} or mute["cameraOff"] != "Muted · Camera off":
                problems.append(f"mute: {mute}")
            # (Zen's own media card may send more as Gecko's indicators change.)
            if mute.get("messages", [])[:2] != ["webrtc:MuteMicrophone", "webrtc:MuteCamera"] or results["unmute"].get("messages", [])[-2:] != ["webrtc:UnmuteMicrophone", "webrtc:UnmuteCamera"]:
                problems.append(f"WebRTC messages: {mute.get('messages')} then {results['unmute'].get('messages')}")
            if results["unmute"]["state"] != "Mic on · Camera on":
                problems.append(f"unmute: {results['unmute']}")
            if clear["toast"] != "4 tabs cleared1 call kept" or not clear["callOpen"] or not clear["pill"]:
                problems.append(f"Clear All: {clear}")
            if go.get("left"):
                problems.append(f"go to call: {go}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print(json.dumps(results, indent=1))
            print("The call shelf showed the call, muted it, survived Clear All and went to the call.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
