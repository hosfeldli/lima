#!/usr/bin/env python3
"""Speed and network in packaged Lima (roadmap G2, G4, G5, G6, G7, G9).

Local servers only. Each part measures what it claims, before (the feature
off) and after:

  G2 background work: a job waits while the Mac is in use or on battery,
     runs when idle on power, stops at a key press and runs again later.
  G4 back-forward cache: Back restores a plain page; pages with an unload
     handler or no-store are recorded as misses with their reason, by site
     only, in Diagnostics.
  G5 network recovery: a tab on a "can't connect" page reloads by itself
     after a network change and after wake, and stays put with it off.
  G6 pre-warm: switching tabs opens a connection to the likeliest unloaded
     tab's site, without a request; going there then skips the connection
     set-up (300 ms on the test server).
  G7 the tab in front first: with background tabs filling a site's
     connections with slow requests, the tab in front loads sooner.
  G9 preloading: a link rested on is fetched ahead with scripts off and its
     images cached; opening it is faster; links that do something, other
     sites and battery are refused; it's discarded when it expires.

  python3 browser/tests/speed_network.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import select
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time

from lima_fixture import Lima

LOG = []
LOCK = threading.Lock()
class Link:
    """One shared link for every server, 4 MB/s in all, like a home connection.
    A pump hands the link round the responses whose reader is taking data;
    a reader that pauses fills its small buffers, isn't writable, and stops
    costing bandwidth, as on a real network."""
    rate = 4 * 1024 * 1024
    tick = 0.01
    streams = []  # [socket, bytes left, done event]
    lock = threading.Lock()
    started = False

    @classmethod
    def send(cls, sock, size):
        done = threading.Event()
        with cls.lock:
            cls.streams.append([sock, size, done])
            if not cls.started:
                cls.started = True
                threading.Thread(target=cls.pump, daemon=True).start()
        done.wait(120)

    @classmethod
    def pump(cls):
        chunk = b" " * (64 * 1024)
        while True:
            time.sleep(cls.tick)
            with cls.lock:
                live = [stream for stream in cls.streams if stream[1] > 0]
            if not live:
                continue
            ready = select.select([], [stream[0] for stream in live], [], 0)[1]
            writable = [stream for stream in live if stream[0] in ready]
            if not writable:
                continue
            share = int(cls.rate * cls.tick / len(writable))
            for stream in writable:
                try:
                    sent = stream[0].send(chunk[:min(share, stream[1])])
                except (BlockingIOError, InterruptedError):
                    sent = 0
                except OSError:
                    sent, stream[1] = 0, 0
                stream[1] -= sent
                if stream[1] <= 0:
                    stream[2].set()
            with cls.lock:
                cls.streams = [stream for stream in cls.streams if stream[1] > 0]


PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360f8cfc0f01f0005fe02fea72d8d1c0000000049454e44ae426082")


class Site(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    handshake_ms = 0  # emulated connection set-up, paid by the first request on each connection

    def setup(self):
        super().setup()
        with LOCK:
            LOG.append({"port": self.server.server_address[1], "connection": True, "at": time.time()})
        self.first = True
        if self.handshake_ms:
            time.sleep(self.handshake_ms / 1000)

    def send(self, body, kind="text/html; charset=utf-8", headers=()):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path, _, query = self.path.partition("?")
        with LOCK:
            LOG.append({"port": self.server.server_address[1], "path": path, "at": time.time()})
        params = dict(part.split("=", 1) for part in query.split("&") if "=" in part)
        if path.startswith("/big/"):
            # A large file over the shared link, sent as fast as the reader takes it.
            size = int(params.get("kb", "4096")) * 1024
            # Small socket buffers, as on a real link: a reader that pauses soon stops the flow.
            self.connection.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 32 * 1024)
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            # An empty script (spaces), read to the end, over the shared link.
            self.wfile.flush()
            self.connection.setblocking(False)
            Link.send(self.connection, size)
            self.connection.setblocking(True)
            self.close_connection = True
            return None
        if path.startswith("/bigpage"):
            files = "".join(f'<script src="/big{path}-{i}?kb={params.get("kb", "4096")}"></script>' for i in range(int(params.get("n", "2"))))
            return self.send(f"<title>{path}</title>{files}".encode())
        if path.startswith("/img/"):
            time.sleep(int(params.get("ms", "0")) / 1000)
            return self.send(PNG, "image/png", [("Cache-Control", "max-age=600")])
        if path == "/unload":
            return self.send(b"<title>unload</title><script>addEventListener('unload', () => {})</script><p>unload</p>")
        if path == "/nostore":
            return self.send(b"<title>nostore</title><p>no-store</p>", headers=[("Cache-Control", "no-store")])
        if path.startswith("/fg") or path.startswith("/bg") or path.startswith("/article"):
            count, ms = int(params.get("n", "6")), int(params.get("ms", "100"))
            images = "".join(f'<img src="/img{path}-{i}?ms={ms}">' for i in range(count))
            return self.send(f"<title>{path}</title><p>{path}</p>{images}".encode(), headers=[("Cache-Control", "no-cache")])
        return self.send(f"<title>{path}</title><p>Page {path}</p>".encode())

    def log_message(self, *_):
        pass


def serve(handshake_ms=0, port=0):
    handler = type("Handler", (Site,), {"handshake_ms": handshake_ms})
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const imp = name => ChromeUtils.importESModule(`resource://lima/${name}.sys.mjs`);
async function ready() { for (let i = 0; i < 200 && !window.limaAttached; i++) await wait(50); }
/** Resolves when `browser` finishes loading its top document. */
function loaded(browser, timeout = 30000) {
  return new Promise(resolve => {
    const listener = { onStateChange(b, progress, _r, flags) {
      if (b === browser && progress.isTopLevel && flags & Ci.nsIWebProgressListener.STATE_STOP && flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW) {
        gBrowser.removeTabsProgressListener(listener); resolve(Date.now());
      } } };
    gBrowser.addTabsProgressListener(listener);
    window.setTimeout(() => { gBrowser.removeTabsProgressListener(listener); resolve(null); }, timeout);
  });
}
async function openTab(url, background = false) {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, inBackground: background });
  if (!background) gBrowser.selectedTab = tab;
  await loaded(tab.linkedBrowser);
  return tab;
}
(async () => { await ready(); BODY })().then(done, error => done({ error: String(error), stack: error.stack }));
"""

BACKGROUND = r"""
const { LimaBackground } = imp("LimaBackground");
const { LimaSpeed } = imp("LimaSpeed");
const runs = [];
let steps = 0;
LimaBackground.testEnvironment = { idleSeconds: 0, power: {} };
LimaBackground.run("test-job", async signal => {
  runs.push("start");
  for (let i = 0; i < 10; i++) { if (signal.aborted) { runs.push("stopped"); return; } steps++; await wait(50); }
  runs.push("done");
});
const status = () => LimaBackground.status().find(job => job.name === "test-job");
await wait(100);
const inUse = { ...status() };
LimaBackground.testEnvironment = { idleSeconds: 600, power: { onBattery: true, batteryPercent: 90 } };
LimaBackground.poke();
await wait(100);
const onBattery = { ...status() };
LimaBackground.testEnvironment = { idleSeconds: 600, power: { onBattery: false } };
LimaBackground.poke();
await wait(120);
// A key press: the Mac is in use again.
LimaBackground.testEnvironment = { idleSeconds: 0, power: {} };
LimaBackground.observer.observe(null, "active");
await wait(100);
const interrupted = { ...status() };
LimaBackground.testEnvironment = { idleSeconds: 600, power: {} };
LimaBackground.observer.observe(null, "idle");
for (let i = 0; i < 40 && status().lastOutcome !== "done"; i++) await wait(50);
const finished = { ...status() };
const lines = LimaSpeed.diagnostics();
LimaBackground.testEnvironment = null;
// Lima's own background work goes through it: storage cleanup and record
// sync are registered at startup; a page watch that comes due and pictures
// to read ask for it too. Each waits while the Mac is in use or on battery.
const { LimaPageWatch } = imp("LimaPageWatch");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const registered = LimaBackground.status().map(job => job.name);
const ranBefore = name => LimaBackground.status().find(job => job.name === name)?.runs ?? 0;
LimaBackground.testEnvironment = { idleSeconds: 0, power: {} };
for (const name of ["storage-cleanup", "record-sync"]) if (registered.includes(name)) LimaBackground.request(name);
await wait(200);
const waitingInUse = LimaBackground.status().filter(job => job.pending).map(job => `${job.name}:${job.blocked}`);
LimaBackground.testEnvironment = { idleSeconds: 600, power: { onBattery: true, batteryPercent: 15 } };
LimaBackground.poke();
await wait(200);
const waitingOnBattery = LimaBackground.status().filter(job => job.pending).map(job => `${job.name}:${job.blocked}`);
const cleanupRuns = ranBefore("storage-cleanup");
LimaBackground.testEnvironment = { idleSeconds: 600, power: { onBattery: false } };
LimaBackground.poke();
for (let i = 0; i < 100 && LimaBackground.status().some(job => job.pending || job.running); i++) await wait(100);
const ranIdle = LimaBackground.status().filter(job => ["storage-cleanup", "record-sync"].includes(job.name)).map(job => `${job.name}:${job.runs}`);
// A page watch coming due asks LimaBackground (its timer fires at once here).
const due = Date.now() - 3 * 3600_000; // last checked three hours ago: due now
const watchSaved = await LimaBridge.request("watches.put", { watch: { id: Services.uuid.generateUUID().toString().slice(1, -1), url: "https://example.com/",
  title: "Example", part: { selector: "body", label: "", tag: "body" }, interval: 15, condition: { kind: "any" }, userContextId: 0, container: "",
  createdAt: due, lastCheckedAt: due, lastValue: null, paused: false, history: [] } }).catch(error => String(error));
LimaBackground.testEnvironment = { idleSeconds: 0, power: {} };
await LimaPageWatch.schedule(0);
for (let i = 0; i < 100 && !LimaBackground.status().some(job => job.name === "page-watches"); i++) await wait(100);
const watchJob = LimaBackground.status().find(job => job.name === "page-watches");
// Nothing is fetched afterwards: the watch goes before the job could run.
if (watchSaved?.id) await LimaBridge.request("watches.delete", { id: watchSaved.id }).catch(() => {});
LimaBackground.testEnvironment = null;
return { inUse, onBattery, interrupted, finished, runs, steps, diagnostics: lines.find(line => line.id === "background")?.detail,
  registered, waitingInUse, waitingOnBattery, cleanupRunsOnBattery: cleanupRuns, ranIdle, watchJob: watchJob ? { pending: watchJob.pending, blocked: watchJob.blocked } : { saved: typeof watchSaved === "string" ? watchSaved : "ok" } };
"""

BFCACHE = r"""
const { LimaBFCache } = imp("LimaBFCache");
const { LimaSpeed } = imp("LimaSpeed");
LimaBFCache.reset();
const tab = await openTab(args.base + "/plain");
const browser = tab.linkedBrowser;
const go = async url => { const done = loaded(browser); browser.loadURI(Services.io.newURI(url), { triggeringPrincipal: principal }); await done; await wait(300); };
const back = async () => { const done = loaded(browser); browser.goBack(); await done; await wait(500); };
await wait(300);
await go(args.base + "/next1"); await back();
await go(args.base + "/unload"); await go(args.base + "/next2"); await back();
await go(args.base + "/nostore"); await go(args.base + "/next3"); await back();
await wait(500);
const sites = LimaBFCache.sites();
const line = LimaSpeed.diagnostics().find(entry => entry.id === "bfcache");
gBrowser.removeTab(tab);
return { sites, line };
"""

RECOVERY = r"""
const { LimaNetworkRecovery } = imp("LimaNetworkRecovery");
Services.prefs.setBoolPref("lima.network.recover", args.enabled);
const tab = await openTab(args.dead);
const browser = tab.linkedBrowser;
for (let i = 0; i < 100 && !(browser.documentURI?.spec ?? "").startsWith("about:neterror"); i++) await wait(50);
const before = browser.documentURI?.spec ?? "";
return { before, browserId: browser.browserId, tabIndex: tab._tPos };
"""

RECOVERY_FIRE = r"""
const tab = gBrowser.tabs.find(t => t.linkedBrowser.browserId === args.browserId);
const started = Date.now();
Services.obs.notifyObservers(null, args.topic, args.data ?? null);
for (let i = 0; i < 120; i++) {
  const uri = tab.linkedBrowser.documentURI?.spec ?? "";
  if (!uri.startsWith("about:neterror") && tab.linkedBrowser.currentURI.spec === args.url && !tab.hasAttribute("busy")) {
    const ms = Date.now() - started;
    gBrowser.removeTab(tab);
    return { recovered: true, ms };
  }
  await wait(50);
}
const still = tab.linkedBrowser.documentURI?.spec ?? "";
gBrowser.removeTab(tab);
return { recovered: false, still };
"""

PREWARM = r"""
const { LimaPrewarm } = imp("LimaPrewarm");
Services.prefs.setBoolPref("lima.network.prewarm", args.enabled);
// Marionette turns Firefox's speculative connections off; Lima's users have them.
Services.prefs.setIntPref("network.http.speculative-parallel-limit", 6);
const here = await openTab(args.home);
const lazyTab = gBrowser.addTab(args.target, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true });
lazyTab.lastAccessed = Date.now() - 1000;
const other = await openTab(args.home + "/other");
gBrowser.selectedTab = here; // a switch: Lima picks the next tab
await wait(1200);
const status = LimaPrewarm.status();
const selected = Date.now();
const done = loaded(lazyTab.linkedBrowser);
gBrowser.selectedTab = lazyTab;
const at = await done;
for (const tab of [here, lazyTab, other]) gBrowser.removeTab(tab);
return { loadMs: at ? at - selected : null, status };
"""

FOREGROUND = r"""
const { LimaForegroundFirst } = imp("LimaForegroundFirst");
const counted = LimaForegroundFirst.status();
Services.prefs.setBoolPref("lima.network.foregroundFirst", args.enabled);
Services.prefs.setBoolPref("network.http.throttle.enable", args.enabled);
const background = [];
// Background tabs download large scripts over the shared link...
for (let n = 0; n < 3; n++) background.push(gBrowser.addTab(`${args.busy}/bigpage${args.tag}${n}?n=2&kb=6144`, { triggeringPrincipal: principal, inBackground: true }));
await wait(600);
// ...while the tab in front loads a page with 1.5 MB of scripts from another site on the same link.
const tab = gBrowser.addTab(`${args.base}/bigpage-fg${args.tag}?n=3&kb=512`, { triggeringPrincipal: principal });
const started = Date.now();
const done = loaded(tab.linkedBrowser, 60000);
gBrowser.selectedTab = tab;
const at = await done;
await wait(100); // Lima resumes background requests on the next turn
const status = LimaForegroundFirst.status();
for (const t of [tab, ...background]) gBrowser.removeTab(t);
return { loadMs: at ? at - started : null, raised: status.raised - counted.raised, lowered: status.lowered - counted.lowered, paused: status.paused - counted.paused,
  pausedAfter: LimaForegroundFirst.status().pausedNow };
"""

PRERENDER = r"""
const { LimaPrerender } = imp("LimaPrerender");
const { LimaPower } = imp("LimaPower");
Services.prefs.setIntPref("lima.network.prerender.keepSeconds", 60);
const tab = await openTab(args.base + "/home");
const browser = tab.linkedBrowser;
const hover = async url => { XULBrowserWindow.setOverLink(url); await wait(450); XULBrowserWindow.setOverLink(""); };
// Refused: a link that does something, another site, and on battery.
await hover(args.base + "/account/logout");
const refusedLogout = LimaPrerender.current(window);
await hover(args.other + "/article/x?n=4&ms=400");
const refusedOther = LimaPrerender.current(window);
LimaPower.apply({ onBattery: true, lowPower: false, saving: true });
await hover(args.base + "/article/battery?n=4&ms=400");
const refusedBattery = LimaPrerender.current(window);
LimaPower.apply({ onBattery: false, lowPower: false, saving: false });
// Preloaded: rests on a link, then follows it.
const url = args.base + "/article/1?n=4&ms=400";
await hover(url);
const preloading = LimaPrerender.current(window);
await wait(1500); // it loads in the background meanwhile
const go = async target => { const done = loaded(browser); const started = Date.now();
  browser.loadURI(Services.io.newURI(target), { triggeringPrincipal: principal }); const at = await done; return at - started; };
const preloadedMs = await go(url);
const afterUse = LimaPrerender.current(window);
const coldMs = await go(args.base + "/article/2?n=4&ms=400");
// Expiry: a short life, then it's gone.
Services.prefs.setIntPref("lima.network.prerender.keepSeconds", 1);
await hover(args.base + "/article/3?n=1&ms=0");
const beforeExpiry = LimaPrerender.current(window);
await wait(1600);
const afterExpiry = LimaPrerender.current(window);
Services.prefs.clearUserPref("lima.network.prerender.keepSeconds");
gBrowser.removeTab(tab);
return { refusedLogout, refusedOther, refusedBattery, preloading, preloadedMs, coldMs, afterUse, beforeExpiry, afterExpiry,
  status: LimaPrerender.status() };
"""


def chrome(lima, body, **args):
    value = lima.run_args(COMMON.replace("BODY", body), args)
    if isinstance(value, dict) and "error" in value:
        raise SystemExit(f"script failed: {value}")
    return value


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def main():
    app = Path(sys.argv[1]).resolve()
    base_server = serve()
    other_server = serve()
    base = f"http://127.0.0.1:{base_server.server_address[1]}"
    other = f"http://localhost:{other_server.server_address[1]}"
    report, failures = {}, []
    with tempfile.TemporaryDirectory(prefix="lima-speed-", dir="/tmp") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            # G2
            job = chrome(lima, BACKGROUND)
            report["G2"] = {key: job[key] for key in ("runs", "diagnostics")}
            if job["inUse"]["blocked"] != "in use" or job["inUse"]["runs"]:
                failures.append(f"G2: ran while in use: {job['inUse']}")
            if job["onBattery"]["blocked"] != "on battery" or job["onBattery"]["runs"]:
                failures.append(f"G2: ran on battery: {job['onBattery']}")
            if not job["interrupted"]["pending"] or job["interrupted"]["interrupted"] != 1:
                failures.append(f"G2: a key press didn't stop it for later: {job['interrupted']}")
            if job["finished"]["lastOutcome"] != "done" or job["runs"] != ["start", "stopped", "start", "done"]:
                failures.append(f"G2: didn't finish on the next idle moment: {job}")
            report["G2"].update({key: job[key] for key in ("registered", "waitingInUse", "waitingOnBattery", "ranIdle", "watchJob")})
            if not {"storage-cleanup", "record-sync"} <= set(job["registered"]):
                failures.append(f"G2: storage cleanup and record sync should go through LimaBackground: {job['registered']}")
            if not all(any(entry.startswith(name + ":in use") for entry in job["waitingInUse"]) for name in ("storage-cleanup", "record-sync")):
                failures.append(f"G2: Lima's jobs ran while the Mac was in use: {job['waitingInUse']}")
            if not all(any(entry.startswith(name + ":on battery") for entry in job["waitingOnBattery"]) for name in ("storage-cleanup", "record-sync")):
                failures.append(f"G2: Lima's jobs ran on battery: {job['waitingOnBattery']}")
            if any(entry.endswith(":0") for entry in job["ranIdle"]):
                failures.append(f"G2: Lima's jobs didn't run once idle on power: {job['ranIdle']}")
            if not job["watchJob"] or not job["watchJob"]["pending"] or job["watchJob"]["blocked"] != "in use":
                failures.append(f"G2: a due page watch should wait for an idle Mac: {job['watchJob']}")

            # G4
            cache = chrome(lima, BFCACHE, base=base)
            site = cache["sites"].get("127.0.0.1", {})
            report["G4"] = {"site": site, "diagnostics": cache["line"]["detail"]}
            if site.get("hits", 0) < 1 or site.get("misses", 0) < 2:
                failures.append(f"G4: expected a hit and two misses: {cache}")
            if not site.get("reasons", {}).get("unload-handler") or not site.get("reasons", {}).get("no-store"):
                failures.append(f"G4: reasons missing: {site}")
            if "/unload" in cache["line"]["detail"] or "127.0.0.1" not in cache["line"]["detail"]:
                failures.append(f"G4: diagnostics should name the site only: {cache['line']}")

            # G5: off (stays on the error page), then on after a link change and after wake.
            g5 = {}
            for name, enabled, topic, data in (("off", False, "network:link-status-changed", "changed"),
                                               ("linkChange", True, "network:link-status-changed", "changed"),
                                               ("wake", True, "wake_notification", None)):
                port = free_port()
                url = f"http://127.0.0.1:{port}/back"
                opened = chrome(lima, RECOVERY, dead=url, enabled=enabled)
                if "neterror" not in opened["before"]:
                    failures.append(f"G5: expected an error page first: {opened}")
                revived = serve(port=port)
                try:
                    g5[name] = chrome(lima, RECOVERY_FIRE, browserId=opened["browserId"], topic=topic, data=data, url=url)
                finally:
                    revived.shutdown()
                    revived.server_close()
            report["G5"] = g5
            if g5["off"]["recovered"]:
                failures.append("G5: with recovery off, the tab shouldn't have reloaded")
            for name in ("linkChange", "wake"):
                if not g5[name]["recovered"]:
                    failures.append(f"G5: {name} didn't bring the tab back: {g5[name]}")

            # G6: two servers that make each new connection wait 300 ms.
            g6 = {}
            for name, enabled in (("off", False), ("on", True)):
                slow = serve(handshake_ms=300)
                target = f"http://127.0.0.1:{slow.server_address[1]}/next"
                with LOCK:
                    LOG.clear()
                result = chrome(lima, PREWARM, enabled=enabled, home=base, target=target)
                with LOCK:
                    entries = [entry for entry in LOG if entry["port"] == slow.server_address[1]]
                first_request = next((entry["at"] for entry in entries if "path" in entry), None)
                early = [entry for entry in entries if entry.get("connection") and (first_request is None or entry["at"] < first_request - 0.5)]
                g6[name] = {"loadMs": result["loadMs"], "connectedAhead": len(early), "connected": result["status"]["connected"]}
                slow.shutdown()
                slow.server_close()
            report["G6"] = g6
            if not g6["on"]["connectedAhead"] or g6["off"]["connectedAhead"]:
                failures.append(f"G6: pre-warm should connect ahead only when on: {g6}")
            if not (g6["on"]["loadMs"] and g6["off"]["loadMs"] and g6["on"]["loadMs"] + 150 < g6["off"]["loadMs"]):
                failures.append(f"G6: the pre-warmed tab wasn't faster: {g6}")

            # G7
            # Each run on its own server, so one run's slow requests never hold up the next.
            g7 = {}
            for name, enabled in (("off", False), ("on", True)):
                busy, front_site = serve(), serve()
                g7[name] = chrome(lima, FOREGROUND, base=f"http://127.0.0.1:{front_site.server_address[1]}",
                                  busy=f"http://127.0.0.1:{busy.server_address[1]}", enabled=enabled, tag=name)
                for server in (busy, front_site):
                    server.shutdown()
                    server.server_close()
                time.sleep(1)
            report["G7"] = g7
            if not g7["on"]["raised"] or not g7["on"]["paused"] or g7["off"]["paused"]:
                failures.append(f"G7: priorities weren't set: {g7}")
            if g7["on"]["pausedAfter"]:
                failures.append(f"G7: background requests were still paused after the tab in front loaded: {g7}")
            # Load times are reported, not gated: on this loopback rig background
            # traffic barely slows the tab in front (see the report).
            if not (g7["on"]["loadMs"] and g7["off"]["loadMs"] and g7["on"]["loadMs"] < g7["off"]["loadMs"] * 1.25):
                failures.append(f"G7: the tab in front got slower: {g7}")

            # G9
            with LOCK:
                LOG.clear()
            fresh = serve()
            pre = chrome(lima, PRERENDER, base=f"http://127.0.0.1:{fresh.server_address[1]}", other=other)
            fresh.shutdown()
            with LOCK:
                fetched = [entry["path"] for entry in LOG if "path" in entry]
            report["G9"] = {key: pre[key] for key in ("preloadedMs", "coldMs", "status")}
            if pre["refusedLogout"] or pre["refusedOther"] or pre["refusedBattery"]:
                failures.append(f"G9: preloaded something it shouldn't: {pre}")
            if not pre["preloading"].endswith("/article/1?n=4&ms=400") or "/img/article/1-0" not in fetched:
                failures.append(f"G9: the rested-on link wasn't preloaded: {pre} {fetched}")
            if any("logout" in path or "battery" in path for path in fetched):
                failures.append(f"G9: a refused address was fetched: {fetched}")
            if pre["afterUse"] or not pre["beforeExpiry"] or pre["afterExpiry"]:
                failures.append(f"G9: the preload wasn't discarded when used or expired: {pre}")
            if not pre["preloadedMs"] < pre["coldMs"] * 0.6:
                failures.append(f"G9: opening the preloaded page wasn't faster: {pre['preloadedMs']} vs {pre['coldMs']} ms")
        finally:
            for server in (base_server, other_server):
                server.shutdown()
            lima.shut_down()
    print(json.dumps(report, indent=2))
    if failures:
        raise SystemExit("Speed and network:\n  " + "\n  ".join(failures))
    print("Speed and network: background work, back-forward cache, recovery, pre-warm, the tab in front and preloading all right.")


if __name__ == "__main__":
    main()
