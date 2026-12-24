#!/usr/bin/env python3
"""Recipe timers between a Mac and the phone, end to end, in the visible Simulator.

Starts services/sync-relay/relay.py on a free local port and plays a Mac there
the way LimaRuntime does (relay_crypto.py: the same HKDF ids and ChaChaPoly
sealing): it makes the pairing for a fresh code and puts a running timer for
step 2 of a recipe. It saves that recipe in the phone's Cookbook (the app's
data folder in the Simulator), then runs LimaPhoneUITests/TimerSyncFlowTests,
which pairs the phone with the code through the Sync screen. Then it checks
that the phone's own state comes back on the relay: named "iPhone", the Mac's
timer paused by the phone and step 1's started there. When it sees that, the
"Mac" starts step 3's timer, which the test waits to see arrive live.

Usage: timer_sync_e2e.py [simulator name]   (default: $PHONE_SIM or "iPhone 18 Pro")
"""
import base64
import http.client
import json
import os
import pathlib
import shutil
import subprocess
import sys
import threading
import time

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "services" / "sync-relay"))
import relay_crypto as crypto  # noqa: E402
import relay as relay_module  # noqa: E402

SIM = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("PHONE_SIM", "iPhone 18 Pro")
DERIVED = ROOT / "build" / "phone"
APP = DERIVED / "Build/Products/Debug-iphonesimulator/Lima.app"
RECIPE_ID = "timer-sync-soup"
TITLE = "Timer Sync Soup"
TEN_MIN = 10 * 60 * 1000


def now_ms():
    return int(time.time() * 1000)


class Mac:
    """A Mac on the local relay: its pairing and its timers state."""

    def __init__(self, port, code):
        self.port, self.creds = port, crypto.Credentials(code)
        self.handle = self.creds.handle("mac-e2e")
        self.channel = self.creds.channel("timers")

    def request(self, method, path, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        connection.request(method, path, body=body, headers={"Authorization": self.creds.bearer})
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, data

    def pair(self):
        record = json.dumps({"check": "Lima sync pairing v1", "made": now_ms()}).encode()
        status, _ = self.request("PUT", f"/v1/g/{self.creds.group}/pairing", crypto.seal(record, self.creds.pairing_key))
        assert status == 201, f"pairing: {status}"

    def put(self, timers):
        state = {"v": 1, "name": "Kitchen Mac", "at": now_ms(), "timers": timers, "runs": []}
        status, _ = self.request("PUT", f"/v1/g/{self.creds.group}/state/{self.channel}/{self.handle}?ttl=86400",
                                 crypto.seal_json(state, self.creds.live_key))
        assert status == 200, f"state: {status}"

    def others(self):
        status, data = self.request("GET", f"/v1/g/{self.creds.group}/state/{self.channel}")
        assert status == 200, f"states: {status}"
        out = {}
        for item in json.loads(data)["states"]:
            if item["d"] != self.handle:
                out[item["d"]] = crypto.open_json(base64.b64decode(item["data"]), self.creds.live_key)
        return out


def timer(step, label, minutes, rev, by, **state):
    sid = f"{RECIPE_ID}/{step}/0"
    out = {"sid": sid, "cookbook": RECIPE_ID, "step": step, "index": 0, "rev": rev, "by": by,
           "title": TITLE, "label": label, "durationMs": minutes * 60_000}
    out.update(state)
    return out


def recipe_record():
    at = now_ms()
    return {"id": RECIPE_ID, "title": TITLE, "chapter": "", "note": "", "savedAt": at, "updatedAt": at,
            "state": {}, "recipe": {"title": TITLE, "servings": 4,
                                    "ingredients": [{"text": "1 l stock", "name": "stock", "quantity": 1, "unit": "l"}],
                                    "steps": [{"text": "Boil the stock for 5 minutes."},
                                              {"text": "Add the vegetables and simmer for 10 minutes."},
                                              {"text": "Take off the heat and rest for 15 minutes."}]}}


def run(*args, **kwargs):
    print("+", " ".join(str(a) for a in args), flush=True)
    return subprocess.run([str(a) for a in args], check=True, **kwargs)


def main():
    if subprocess.run(["open", "-a", "Simulator"], capture_output=True).returncode:
        subprocess.run(["open", "-a", "DeviceHub"], check=False)
    subprocess.run(["xcrun", "simctl", "boot", SIM], check=False, capture_output=True)
    run("xcrun", "simctl", "bootstatus", SIM, "-b", stdout=subprocess.DEVNULL)

    relay = relay_module.Relay(group_rate=10_000, address_rate=10_000)
    server = relay_module.serve(relay, "127.0.0.1", 0)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}"
    print(f"relay on {url}", flush=True)

    code = crypto.new_code()
    mac = Mac(port, code)
    mac.pair()
    started = now_ms()
    mac.put([timer(1, "10 min", 10, started, mac.handle, state="running", endsAt=started + TEN_MIN)])

    xcode = ["xcodebuild", "-project", ROOT / "phone/LimaPhone.xcodeproj", "-scheme", "LimaPhone", "-sdk", "iphonesimulator",
             "-destination", f"platform=iOS Simulator,name={SIM}", "-derivedDataPath", DERIVED, "CODE_SIGNING_ALLOWED=NO"]
    DERIVED.mkdir(parents=True, exist_ok=True)
    with open(DERIVED / "timer-sync-build.log", "w") as log:
        built = subprocess.run([str(a) for a in xcode] + ["build-for-testing"], stdout=log, stderr=subprocess.STDOUT)
    if built.returncode:
        sys.exit(f"build failed: see {DERIVED / 'timer-sync-build.log'}")
    run("xcrun", "simctl", "install", SIM, APP)
    data = pathlib.Path(subprocess.run(["xcrun", "simctl", "get_app_container", SIM, "dev.lima.phone", "data"],
                                       check=True, capture_output=True, text=True).stdout.strip())
    lima = data / "Library/Application Support/Lima"
    shutil.rmtree(lima / "Sync", ignore_errors=True)
    (lima / "Cookbook/recipes").mkdir(parents=True, exist_ok=True)
    (lima / "Cookbook/recipes" / f"{RECIPE_ID}.json").write_text(json.dumps(recipe_record()))

    seen = {"named": False, "paused": False, "started": False, "answered": False}
    stop = threading.Event()

    def watch():
        """Reads the phone's state as it changes; answers once it has paused and started."""
        while not stop.is_set():
            try:
                for state in mac.others().values():
                    if not state:
                        continue
                    seen["named"] |= state.get("name") == "iPhone" and state.get("v") == 1
                    timers = {t["sid"]: t for t in state.get("timers", [])}
                    mine = timers.get(f"{RECIPE_ID}/1/0")
                    seen["paused"] |= bool(mine and mine["state"] == "paused" and mine["by"] != mac.handle and mine["rev"] > started)
                    other = timers.get(f"{RECIPE_ID}/0/0")
                    seen["started"] |= bool(other and other["state"] == "running" and other["by"] != mac.handle)
                    if seen["paused"] and seen["started"] and not seen["answered"]:
                        # The Mac republishes the merged picture, with a new timer for step 3.
                        rev = now_ms()
                        mac.put(list(timers.values()) + [timer(2, "15 min", 15, rev, mac.handle, state="running", endsAt=rev + 15 * 60_000)])
                        seen["answered"] = True
                        print("mac: saw the phone's pause and start; started step 3's timer", flush=True)
            except Exception as error:  # noqa: BLE001 — keep watching while the test runs
                print(f"watch: {error}", flush=True)
            stop.wait(0.5)

    threading.Thread(target=watch, daemon=True).start()
    environment = dict(os.environ, TEST_RUNNER_LIMA_RELAY_URL=url, TEST_RUNNER_LIMA_SYNC_CODE=code,
                       TEST_RUNNER_LIMA_SYNC_RECIPE_TITLE=TITLE)
    if os.environ.get("LIMA_SHOTS"):
        environment["TEST_RUNNER_LIMA_SHOTS"] = os.environ["LIMA_SHOTS"]
    result = subprocess.run([str(a) for a in xcode] + ["test-without-building",
                            "-only-testing:LimaPhoneUITests/TimerSyncFlowTests"], env=environment)
    stop.set()
    server.shutdown()
    # Leave the app unpaired and without the test recipe for the other flows.
    shutil.rmtree(lima / "Sync", ignore_errors=True)
    (lima / "Cookbook/recipes" / f"{RECIPE_ID}.json").unlink(missing_ok=True)
    failures = [name for name, ok in seen.items() if not ok]
    print(f"timer sync: phone state {seen}", flush=True)
    if result.returncode or failures:
        sys.exit(f"timer sync end to end failed (xcodebuild {result.returncode}, missing: {failures or 'none'})")
    print("timer sync end to end: passed", flush=True)


if __name__ == "__main__":
    main()
