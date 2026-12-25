#!/usr/bin/env python3
"""Lima for iPhone's pages as a container on the Mac, end to end: packaged
Lima and the phone app in the Simulator, through Lima's relay.

services/sync-relay/relay.py runs on a free local port; Lima pairs there and
the phone pairs with Lima's code (phone/LimaPhoneUITests/PhoneTabsFlowTests,
in the on-screen Simulator). Then:

  1. The phone opens a page: Lima makes a container named "iPhone" with the
     phone's icon in its main window, the page in it, within a couple of
     seconds of the phone saying so, and no other tab moves.
  2. A tab opened in that container on the Mac shows on the phone.
  3. Opened on the Mac, the page the phone has in front is view only ("In use
     on iPhone") and follows the phone's scrolling live.
  4. The Mac's first click takes it over: Lima's page goes live, and the
     phone's copy says the Mac has it (the phone's bar).
  5. "Show iPhone tabs on your Mac" off on the phone: the iPhone container
     leaves the Mac.

    python3 browser/tests/phone_tabs.py build/Lima.app [simulator name]
Set LIMA_TEST_VISIBLE=1 to watch Lima too (the Simulator is always on screen).
"""
import base64
import http.client
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "phone" / "scripts"))
import relay_crypto as crypto  # noqa: E402
import sync_everything as harness  # noqa: E402
from sync_everything import chrome, start, start_relay  # noqa: E402
from sync_live import COMMON, HANDOFF, LIVE_SELECT, LIVE_VIEW, in_page, page_input, serve_pages  # noqa: E402

DERIVED = ROOT / "build" / "phone"
PHONE_APP = DERIVED / "Build/Products/Debug-iphonesimulator/Lima.app"
BUNDLE = "dev.lima.phone"
MAC_TITLE = "From the Mac"

PHONE = COMMON + HANDOFF + r"""
const { LimaPhoneTabs } = ChromeUtils.importESModule("resource://lima/LimaPhoneTabs.sys.mjs");
const iphone = () => groups().find(group => LimaContainers.isContainer(group) && group.label === "iPhone") ?? null;
"""

# The iPhone container as it is: its tabs, its icon, where it is, and every other tab's place.
SHAPE = PHONE + r"""
const folder = iphone();
const others = [...win.gBrowser.tabs].filter(tab => !folder || !folder.contains(tab)).map(tab => tabURL(tab) + "|" + (tab.group?.label ?? ""));
return { at: Date.now(), shape: folder ? containerShape("iPhone") : null, icon: (() => { try { return folder?.iconURL ?? null; } catch { return null; } })(),
  window: !!folder && folder.ownerDocument === win.document, others, phones: LimaPhoneTabs.debug(),
  containers: JSON.parse(Services.prefs.getStringPref("lima.sync.containers", "{}")) };
"""

UNTIL_SHAPE = PHONE + r"""
const want = args.url;
await until(() => { const shape = iphone() ? containerShape("iPhone") : null; return args.gone ? !iphone() : shape?.some(line => line.endsWith(" " + want)); }, args.ms ?? 30000);
return { at: Date.now(), there: !!iphone(), shape: iphone() ? containerShape("iPhone") : null, phones: LimaPhoneTabs.debug() };
"""

MAC_OPEN = PHONE + r"""
const folder = iphone();
const tab = lazyTab(args.url, args.title, LimaContainers.containerOfFolder(folder));
folder.addTabs([tab]);
return Date.now();
"""

BEFORE = COMMON + r"""
pin("https://example.org/mac-own", "Mac's own");
const { code } = await call("sync.pair", {});
return { code, others: [...win.gBrowser.tabs].map(tab => tabURL(tab) + "|" + (tab.group?.label ?? "")) };
"""


class Relay:
    """Reads the phone's own states on the relay, as a Mac would."""

    def __init__(self, url, code):
        self.port = int(url.rsplit(":", 1)[1])
        self.creds = crypto.Credentials(code)

    def states(self, name):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        connection.request("GET", f"/v1/g/{self.creds.group}/state/{self.creds.channel(name)}", headers={"Authorization": self.creds.bearer})
        response = connection.getresponse()
        data = response.read()
        connection.close()
        if response.status != 200:
            return {}
        out = {}
        for item in json.loads(data)["states"]:
            try:
                out[item["d"]] = crypto.open_json(base64.b64decode(item["data"]), self.creds.live_key)
            except Exception:  # noqa: BLE001 — an empty or foreign state
                pass
        return out

    def phone(self):
        return next((state for state in self.states("tabs").values() if state and state.get("phone")), None)


# The relay allows a group 600 requests a minute, the phone's and Lima's
# included: polling it ten times a second would take them all.
RELAY_EVERY = 0.5


def wait_for(test, seconds=30, every=0.1):
    end = time.time() + seconds
    while True:
        value = test()
        if value or time.time() > end:
            return value
        time.sleep(every)


def simulator(sim):
    if subprocess.run(["open", "-a", "Simulator"], capture_output=True).returncode:
        subprocess.run(["open", "-a", "DeviceHub"], check=False)
    subprocess.run(["xcrun", "simctl", "boot", sim], check=False, capture_output=True)
    subprocess.run(["xcrun", "simctl", "bootstatus", sim, "-b"], check=True, stdout=subprocess.DEVNULL)


def main(app, sim):
    harness.APP = app
    problems, timings = [], {}

    def check(ok, message):
        print(("  ok   " if ok else "  FAIL ") + message, flush=True)
        if not ok:
            problems.append(message)

    simulator(sim)
    xcode = ["xcodebuild", "-project", ROOT / "phone/LimaPhone.xcodeproj", "-scheme", "LimaPhone", "-sdk", "iphonesimulator",
             "-destination", f"platform=iOS Simulator,name={sim}", "-derivedDataPath", DERIVED, "CODE_SIGNING_ALLOWED=NO"]
    DERIVED.mkdir(parents=True, exist_ok=True)
    with open(DERIVED / "phone-tabs-build.log", "w") as log:
        built = subprocess.run([str(a) for a in xcode] + ["build-for-testing"], stdout=log, stderr=subprocess.STDOUT)
    if built.returncode:
        sys.exit(f"phone build failed: see {DERIVED / 'phone-tabs-build.log'}")
    subprocess.run(["xcrun", "simctl", "terminate", sim, BUNDLE], capture_output=True)
    subprocess.run(["xcrun", "simctl", "install", sim, PHONE_APP], check=True)
    data = pathlib.Path(subprocess.run(["xcrun", "simctl", "get_app_container", sim, BUNDLE, "data"],
                                       check=True, capture_output=True, text=True).stdout.strip())
    lima_dir = data / "Library/Application Support/Lima"
    # A phone that was never paired, with no pages open.
    subprocess.run(["rm", "-rf", str(lima_dir / "Sync")], check=False)
    for key in ("browse.pages", "browse.titles", "browse.selected"):
        subprocess.run(["xcrun", "simctl", "spawn", sim, "defaults", "delete", BUNDLE, key], capture_output=True)

    with tempfile.TemporaryDirectory(prefix="lpt-", dir="/tmp") as base:
        base = Path(base)
        server, pages = serve_pages(base / "pages")
        (base / "pages" / "mac.html").write_text(f"<title>{MAC_TITLE}</title><h1>{MAC_TITLE}</h1>")
        plan, from_mac = f"{pages}/plan.html", f"{pages}/mac.html"
        relay_process, harness.RELAY_URL = start_relay(base)
        sync_dir = base / "drive"
        sync_dir.mkdir()
        lima = None
        ui = None
        try:
            lima = start(base / "mac", sync_dir)
            before = chrome(lima, BEFORE)
            code = before["code"]
            relay = Relay(harness.RELAY_URL, code)
            environment = dict(os.environ, TEST_RUNNER_LIMA_RELAY_URL=harness.RELAY_URL, TEST_RUNNER_LIMA_SYNC_CODE=code,
                               TEST_RUNNER_LIMA_TABS_PLAN=plan, TEST_RUNNER_LIMA_TABS_MAC_TITLE=MAC_TITLE, TEST_RUNNER_LIMA_TABS_WAIT_OFF="20")
            if os.environ.get("LIMA_SHOTS"):
                environment["TEST_RUNNER_LIMA_SHOTS"] = os.environ["LIMA_SHOTS"]
            ui_log = open(DERIVED / "phone-tabs-ui.log", "w")
            ui = subprocess.Popen([str(a) for a in xcode] + ["test-without-building", "-only-testing:LimaPhoneUITests/PhoneTabsFlowTests"],
                                  env=environment, stdout=ui_log, stderr=subprocess.STDOUT)

            # 1. The phone opens the plan page: an iPhone container with it, quickly.
            said = wait_for(lambda: (state := relay.phone()) and any(tab.get("url") == plan for tab in state.get("tabs", [])) and time.time(), 180, RELAY_EVERY)
            check(bool(said), "the phone says on the relay what it has open, as a phone named iPhone")
            made = chrome(lima, UNTIL_SHAPE, {"url": plan, "ms": 15000})
            if said and made:
                timings["container"] = made["at"] - int(said * 1000)
            shape = chrome(lima, SHAPE)
            check(bool(shape["shape"]) and any(line.endswith(" " + plan) for line in shape["shape"]),
                  f"the Mac shows the phone's page in a container named iPhone: {shape['shape']} {shape['phones']}")
            check(timings.get("container", 99999) < 2500, f"within a couple of seconds of the phone saying so: {timings.get('container')} ms")
            check(shape["window"] and shape["icon"] and "phone" in str(shape["icon"]), f"in the main window, with the phone's icon: {shape['icon']}")
            check(any(choice.get("mode") == "phone" for choice in shape["containers"].values()), f"linked to the phone: {shape['containers']}")
            check(set(before["others"]) <= set(shape["others"]), f"no other tab moved: {before['others']} -> {shape['others']}")

            # 2. A tab the Mac opens in the iPhone container shows on the phone.
            added = chrome(lima, MAC_OPEN, {"url": from_mac, "title": MAC_TITLE})
            arrived = wait_for(lambda: (state := relay.phone()) and any(tab.get("url") == from_mac for tab in state.get("tabs", [])) and time.time(), 30, RELAY_EVERY)
            if arrived:
                timings["toPhone"] = int(arrived * 1000) - added
            check(bool(arrived), f"a tab opened in the iPhone container on the Mac is one of the phone's pages ({timings.get('toPhone')} ms)")

            # 3. Opened on the Mac, the phone's page is view only and follows the phone.
            time.sleep(3)  # the UI test closes the page list and goes back to the plan
            chrome(lima, COMMON + LIVE_SELECT, {"url": plan})
            held = chrome(lima, COMMON + LIVE_VIEW, {"url": plan, "phase": "held", "ms": 30000})
            view = (held or {}).get("view") or {}
            check(view.get("phase") == "held" and "iPhone" in view.get("title", "") and view.get("action") == "Take Over",
                  f"the Mac shows the phone's page view only: In use on iPhone, click to take over: {view}")
            ys = []

            def scrolled():
                y = in_page(lima, "return Math.round(scrollY);", [])
                if y is not None and (not ys or ys[-1] != y):
                    ys.append(y)
                return len(ys) >= 3 and max(ys) > 100

            followed = wait_for(scrolled, 60, 0.3)
            phone_view = next(iter(relay.states("view").values()), None)
            check(bool(followed), f"and it follows the phone's scrolling live: Mac at {ys}, the phone's view {phone_view and phone_view.get('scroll')}"
                  f" {chrome(lima, COMMON + HANDOFF + 'return { views: live().views, log: live().log.slice(-10) };')}")

            # 4. The first click takes it over; the phone's copy shows the bar (the UI test waits for it).
            clicked = time.time()
            page_input(lima, [("click", "h1")])
            gone = chrome(lima, COMMON + LIVE_VIEW, {"url": plan, "phase": "none", "ms": 12000})
            if gone and not gone["view"]:
                timings["takeOver"] = gone["at"] - int(clicked * 1000)
            check(bool(gone) and not gone["view"] and not gone["lock"], f"the Mac's first click takes it over: its page is live ({timings.get('takeOver')} ms) {gone and gone['log']}")
            given = wait_for(lambda: (state := relay.phone()) and not any(tab.get("selected") and tab.get("url") == plan for tab in state.get("tabs", [])), 15, RELAY_EVERY)
            check(bool(given), "the phone stops claiming the page it handed over")

            # 5. Turned off on the phone: the iPhone container leaves the Mac.
            off = chrome(lima, UNTIL_SHAPE, {"gone": True, "ms": 100000})
            check(bool(off) and not off["there"], f"'Show iPhone tabs on your Mac' off: the iPhone container leaves the Mac: {off}")
            check(relay.phone() is None, "and the phone's tabs leave the relay")
            ui.wait(timeout=300)
            ui_log.close()
            ok = ui.returncode == 0
            if not ok:
                tail = (DERIVED / "phone-tabs-ui.log").read_text().splitlines()[-40:]
                print("\n".join(tail))
            check(ok, "the phone's half (PhoneTabsFlowTests) passed")
        finally:
            if ui is not None and ui.poll() is None:
                ui.terminate()
            if lima is not None and getattr(lima, "process", None) is not None:
                try:
                    lima.quit()
                except Exception:  # noqa: BLE001
                    lima.shut_down()
            relay_process.terminate()
            server.shutdown()
            subprocess.run(["rm", "-rf", str(lima_dir / "Sync")], check=False)
    print(f"phone tabs timings (ms): {timings}")
    if problems:
        raise SystemExit("phone tabs:\n  " + "\n  ".join(problems))
    print("phone tabs: the iPhone container on the Mac, both ways, live, taken over and turned off")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app"), sys.argv[2] if len(sys.argv) > 2 else os.environ.get("PHONE_SIM", "iPhone 18 Pro"))
