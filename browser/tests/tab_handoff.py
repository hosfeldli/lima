#!/usr/bin/env python3
"""Send Tabs to Your Macs (J8) between two runtimes on this Mac: packaged
Lima and a second runtime (`lima-host handoff-peer`, its own data and keys)
over the folder stand-in for Multipeer Connectivity. They pair with a code
both show, the second Mac sends three tabs (scroll position, form contents,
container) and then a folder, Lima says "Test MacBook sent 3 tabs" with
Open and opens them where they were, and Lima sends a tab back. The app
explains Local Network access (Info.plist); nothing grants it here.

A real transfer between two Macs over Multipeer needs a person.

  python3 browser/tests/tab_handoff.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import plistlib
import queue
import subprocess
import sys
import tempfile
import threading
import time

from lima_fixture import Lima


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/long"):
            body = "<!doctype html><title>Long read</title><body style='margin:0'>" + "".join(
                f"<p style='height:100px;margin:0'>Paragraph {i}</p>" for i in range(80))
        elif self.path.startswith("/form"):
            # The title says what the form holds, so the browser can read it.
            body = ("<!doctype html><title>form:</title><input id='name'><textarea id='notes'></textarea>"
                    "<script>setInterval(() => { document.title = 'form:' + document.getElementById('name').value + '|' + "
                    "document.getElementById('notes').value; }, 150);</script>")
        elif self.path.startswith("/plain"):
            body = f"<!doctype html><title>Plain {self.path[-1]}</title><p>Plain"
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *_):
        pass


class Peer:
    """The second Mac: a runtime answering JSON lines."""

    def __init__(self, app, root, loopback):
        key = root / "peer-key"
        key.write_bytes(os.urandom(32))
        key.chmod(0o600)
        environment = dict(os.environ, LIMA_DATA_DIR=str(root / "peer-runtime"), LIMA_KEY_FILE=str(key),
                           LIMA_HANDOFF_LOOPBACK=str(loopback), LIMA_HANDOFF_NAME="Test MacBook", LIMA_LOG_DIR=str(root / "peer-logs"))
        self.process = subprocess.Popen([app / "Contents/MacOS/lima-host", "handoff-peer"], env=environment,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=(root / "peer.log").open("ab"), text=True)
        self.lines = queue.Queue()
        self.events = []
        threading.Thread(target=self.read, daemon=True).start()
        self.wait(lambda line: line.get("ready"), 60)
        self.serial = 0

    def read(self):
        for line in self.process.stdout:
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if "event" in value:
                self.events.append(value)
            self.lines.put(value)

    def wait(self, test, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            try:
                value = self.lines.get(timeout=max(0.1, end - time.time()))
            except queue.Empty:
                break
            if test(value):
                return value
        raise RuntimeError("The second runtime didn't answer")

    def call(self, method, params=None):
        self.serial += 1
        ident = str(self.serial)
        self.process.stdin.write(json.dumps({"id": ident, "method": method, "params": params or {}}) + "\n")
        self.process.stdin.flush()
        answer = self.wait(lambda line: line.get("id") == ident)
        if not answer.get("ok"):
            raise RuntimeError(f"{method}: {answer.get('error')}")
        return answer["result"]

    def event(self, name, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            found = [event for event in self.events if event["event"] == name]
            if found:
                return found[-1]["data"]
            time.sleep(0.1)
        raise RuntimeError(f"No {name} on the second runtime")

    def close(self):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=20)
        except Exception:
            self.process.kill()


COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const value = await test(); if (value) return value; } return test(); };
const { LimaTabHandoff } = ChromeUtils.importESModule("resource://lima/LimaTabHandoff.sys.mjs");
const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const toastButton = label => [...document.querySelectorAll(".lima-toast button")].find(node => node.textContent.trim() === label);
const toastText = () => document.querySelector("#lima-action-notice")?.textContent ?? "";
"""

ENABLE = COMMON + r"""
(async () => {
  await gZenWorkspaces.promiseInitialized;
  await until(() => LimaTabHandoff.debug().status);
  const off = await LimaTabHandoff.handle(window, {});
  ContextualIdentityService.create("Work", "briefcase", "blue");
  const on = await LimaTabHandoff.handle(window, { action: "enable", enabled: true });
  return { before: off.enabled, after: on.enabled, me: on.me, note: on.note };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

NEARBY = COMMON + r"""
(async () => {
  const status = await until(async () => { const value = await LimaTabHandoff.refresh(); return value.nearby.some(peer => peer.name === "Test MacBook") && value; });
  return status;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

ACCEPT = COMMON + r"""
const [code] = arguments;
(async () => {
  const request = await until(() => LimaTabHandoff.debug().pairRequests.at(-1));
  const shown = await until(() => toastText().includes(code) && toastText());
  const button = await until(() => toastButton("Pair"));
  if (!button) return { error: "no Pair button", shown, buttons: [...document.querySelectorAll("button")].filter(node => node.closest(".lima-toast")).map(node => node.textContent), html: document.querySelector("#lima-action-notice")?.outerHTML?.slice(0, 1500) };
  button.click();
  const status = await until(async () => { const value = await LimaTabHandoff.refresh(); return value.paired.length && value; });
  return { request, shown, paired: status.paired };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

RECEIVE = COMMON + r"""
const [[count, base]] = arguments;
(async () => {
  const known = new Set(gBrowser.tabs);
  await until(() => LimaTabHandoff.debug().received.length >= count);
  const shown = await until(() => toastText().includes("Test MacBook sent") && toastText());
  await until(() => toastButton("Open")).then(button => button.click());
  const opened = await until(() => { const tabs = gBrowser.tabs.filter(tab => !known.has(tab)); return tabs.length >= LimaTabHandoff.debug().received.at(-1).tabs.items.length && tabs; });
  const { actorOf } = ChromeUtils.importESModule("resource://lima/LimaPageParts.sys.mjs");
  const out = { shown, tabs: [] };
  for (const tab of opened) {
    gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    await until(() => !browser.webProgress?.isLoadingDocument && /^http/.test(browser.currentURI.spec) && actorOf(browser));
    await wait(800);
    const where = await actorOf(browser)?.sendQuery("part:locate", { part: { selector: "body" } }).catch(() => null);
    out.tabs.push({ pending: tab.hasAttribute("pending"), connected: tab.isConnected, url: browser.currentURI.spec.replace(base, ""), title: browser.contentTitle, scrollY: where?.scroll?.y ?? null,
      container: tab.userContextId ? ContextualIdentityService.getUserContextLabel(tab.userContextId) : "", folder: tab.group?.isZenFolder ? tab.group.label : null });
  }
  out.scrolled = LimaTabHandoff.debug().scrolled;
  return out;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

SEND_BACK = COMMON + r"""
const [[base, peer]] = arguments;
(async () => {
  const tab = gBrowser.addTab(`${base}/plain9`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await until(() => !tab.linkedBrowser.webProgress?.isLoadingDocument && tab.linkedBrowser.contentTitle === "Plain 9");
  await wait(600);
  const words = await LimaTabHandoff.sendTabs(window, [tab], peer);
  return { words };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def main(app):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    with tempfile.TemporaryDirectory(prefix="lima-handoff-", dir="/tmp") as directory:
        root = Path(directory)
        loopback = root / "loopback"
        lima = Lima(app, root)
        lima.environment.update(LIMA_HANDOFF_LOOPBACK=str(loopback), LIMA_HANDOFF_NAME="Studio Mac")
        peer = None
        try:
            problems = []
            plist = plistlib.loads((app / "Contents/Info.plist").read_bytes())
            if "NSLocalNetworkUsageDescription" not in plist or "_lima-tabs._tcp" not in plist.get("NSBonjourServices", []):
                problems.append("Info.plist explains Local Network access and lists the Bonjour service")
            lima.start()
            enabled = lima.run(ENABLE)
            if enabled.get("error") or enabled.get("before") or not enabled.get("after"):
                raise RuntimeError(f"Turning it on: {enabled}")
            peer = Peer(app, root, loopback)
            peer.call("handoff.setEnabled", {"enabled": True})
            nearby = lima.run(NEARBY)
            if nearby.get("error"):
                raise RuntimeError(f"Finding the other Mac: {nearby}")
            mine = enabled["me"]["id"]
            end = time.time() + 20
            while time.time() < end and not any(item["id"] == mine for item in peer.call("handoff.status")["nearby"]):
                time.sleep(0.2)
            code = peer.call("handoff.pair", {"peer": mine})["code"]
            accepted = lima.run_args(ACCEPT, code)
            if accepted.get("error"):
                raise RuntimeError(f"Pairing: {accepted}")
            if accepted["request"].get("code") != code or code not in accepted.get("shown", ""):
                problems.append("both Macs show the same pairing code")
            paired_event = peer.event("handoff.paired")
            if paired_event.get("name") != "Studio Mac" or [item["name"] for item in accepted.get("paired", [])] != ["Test MacBook"]:
                problems.append("both Macs remember each other")
            them = accepted["paired"][0]["id"]
            # Three tabs: scroll, form contents, a container.
            peer.call("handoff.send", {"peer": mine, "tabs": {"sender": "", "items": [
                {"url": f"{base}/long", "title": "Long read", "scroll": "0,2400", "container": "Work"},
                {"url": f"{base}/form", "title": "Form", "formdata": {"id": {"name": "Ada", "notes": "Bring snacks"}, "url": f"{base}/form"}},
                {"url": f"{base}/plain1", "title": "Plain 1"},
            ]}})
            three = lima.run_args(RECEIVE, [1, base])
            if three.get("error"):
                raise RuntimeError(f"Receiving: {three}")
            if "Test MacBook sent 3 tabs" not in three.get("shown", ""):
                problems.append("the toast says who sent how many")
            tabs = {tab["url"]: tab for tab in three.get("tabs", [])}
            if abs((tabs.get("/long", {}).get("scrollY") or 0) - 2400) > 60 or tabs.get("/long", {}).get("container") != "Work":
                problems.append("scroll position and container come back")
            if tabs.get("/form", {}).get("title") != "form:Ada|Bring snacks":
                problems.append("form contents come back")
            # A folder.
            peer.call("handoff.send", {"peer": mine, "tabs": {"sender": "", "folder": "Trip", "items": [
                {"url": f"{base}/plain2", "title": "Plain 2"}, {"url": f"{base}/plain3", "title": "Plain 3"}]}})
            folder = lima.run_args(RECEIVE, [2, base])
            if "sent the folder Trip" not in folder.get("shown", "") or any(tab.get("folder") != "Trip" for tab in folder.get("tabs", []) if tab.get("url") != "about:blank"):
                problems.append("a folder arrives as a folder")
            # And back.
            back = lima.run_args(SEND_BACK, [base, them])
            if back.get("error"):
                raise RuntimeError(f"Sending back: {back}; the other Mac heard {[event['event'] for event in peer.events]}")
            received = peer.event("handoff.received")
            items = received.get("tabs", {}).get("items", [])
            if received.get("name") != "Studio Mac" or [item["url"] for item in items] != [f"{base}/plain9"] or "Sent 1 tab to Test MacBook" not in back.get("words", ""):
                problems.append("Lima sends a tab to the other Mac")
            if problems:
                raise RuntimeError(f"{problems}: {json.dumps({'three': three, 'folder': folder, 'back': back}, indent=2)}")
            print(json.dumps({"pairing": code, "three": three, "folder": folder, "back": back, "peerReceived": items}, indent=2))
        except Exception:
            for log in ("browser.log", "peer.log"):
                if (root / log).exists():
                    sys.stderr.write(f"--- {log}\n" + (root / log).read_text(errors="replace")[-4000:])
            raise
        finally:
            if peer is not None:
                peer.close()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
            server.shutdown()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
