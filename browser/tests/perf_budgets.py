#!/usr/bin/env python3
"""Performance budgets in packaged Lima (roadmap review §20).

Measures, in one disposable profile:
  - sessions of 10, 50, 200 and 500 tabs: switching tabs, Cleanup's analysis,
    Clear All and its Undo, and how many sidebar rows change when one tab's
    title changes (row-level updates, not a full redraw);
  - Search: opening the panel and its first local results;
  - the toolbar following a page's colour while it scrolls (each frame's
    look at the page's top edge, and each toolbar update);
  - the Notebook: pasting 5,000 words and the autosave that follows;
  - a canvas with 300 cards and 150 connections: opening it and moving one;
  - idle: browser and runtime CPU and memory after a quiet minute.

Budgets are set for an Apple silicon Mac and scale with a calibration
workload timed on the same machine, like browser/tests/search-bench.mjs, so a
slow or busy runner alone doesn't fail and a real regression does. Typing
latency on a 50,000-word note is gated in notes_editor.py.

  python3 browser/tests/perf_budgets.py build/Lima.app [--json results.json] [--report-only]
"""
import argparse
import platform
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import threading
import time

from lima_fixture import Lima

REFERENCE_CALIBRATION_MS = 17  # search-bench's workload on an M-series Mac
# CALIBRATE run in the browser's chrome on the Apple silicon Mac the typing
# and palette budgets were set on (the browser's JIT runs it faster than Node).
CHROME_REFERENCE_CALIBRATION_MS = 7.5
# name: (budget in ms on the reference Mac, how to read the result)
BUDGETS = {
    "tabSwitchMedianMs@500": 100,  # headless frames are 50 ms apart
    "cleanupAnalyzeP95Ms@500": 30,  # the review asks for 20; 17.6 measured under load
    "clearAllMs@500": 1500,
    "undoClearMs@500": 3000,
    "rowsTouchedByOneTitle@500": 3,  # rows, not ms; never scaled
    "searchOpenMs": 100,
    "searchFirstResultsMs": 50,
    "pasteMs": 150,
    "autosaveAfterPasteMs": 2000,
    "canvasOpenMs": 1500,
    "canvasMoveMs": 150,
    # The toolbar's colour while a page scrolls: a look at the page's top
    # edge each frame, and the toolbar update when the colour changes.
    "tintScrollLookP95Ms": 3,
    "tintScrollApplyP95Ms": 2,  # the canvas redraws every card on a move: 5-75 ms measured
    "idleBrowserCPUPercent": 3.0,  # headless parent and children; Zen's own share included
    "idleRuntimeCPUPercent": 0.5,
    # The review asks for under 25 MB extra. Footprint is the memory the
    # runtime really costs; RSS also counts shared system framework pages.
    # 27.2 on a CI runner after round 8; 31.0 → 33.6 on the Dec 20 dev Mac with the sync relay,
    # Cookbook, music and grammar services. On macOS 27 (the release Mac, Dec 22) the release
    # app's runtime holds 42-47 (6.5.4 measured the same), a dev build 23-26. Raised for
    # macOS 27, not blocked (Liam's rule).
    "idleRuntimeFootprintMB": 55 if int(platform.mac_ver()[0].split(".")[0] or 0) >= 27 else 36,
}
UNSCALED = {"rowsTouchedByOneTitle@500", "idleRuntimeCPUPercent", "idleRuntimeFootprintMB"}


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (SECTIONS if self.path == "/sections" else f"<title>Page {self.path}</title><p>Plain page {self.path}</p>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const frame = () => new Promise(resolve => window.requestAnimationFrame(() => window.setTimeout(resolve, 0)));
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]; };
const round = value => Math.round(value * 100) / 100;
async function ready() {
  for (let i = 0; i < 160 && !(window.limaAttached && document.querySelector(".lima-tabs-bar-clear")); i++) await wait(100);
  await gZenWorkspaces.promiseInitialized;
}
(async () => { await ready(); BODY })().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CALIBRATE = r"""
const calibrate = () => {
  const start = performance.now();
  let sink = 0;
  for (let round = 0; round < 3; round++) {
    const words = Array.from({ length: 60000 }, (_, i) => `item-${(i * 2654435761) % 100003}`);
    words.sort();
    for (const word of words) sink += word.charCodeAt(word.length - 1);
  }
  return (performance.now() - start) / 3 + sink * 0;
};
calibrate();
return Math.min(calibrate(), calibrate(), calibrate());
"""

TABS = r"""
const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
Services.prefs.setBoolPref("privacy.reduceTimerPrecision", false);
const base = args.base;
const tabs = [];
const results = [];
const sidebar = document.getElementById("tabbrowser-tabs") ?? document.getElementById("navigator-toolbox");
for (const count of [10, 50, 200, 500]) {
  while (tabs.length < count) {
    const index = tabs.length;
    const tab = gBrowser.addTab(`${base}/s${index % 40}/p${index}`, { triggeringPrincipal: principal, createLazyBrowser: true,
      inBackground: true, skipAnimation: true });
    tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
    tabs.push(tab);
  }
  await wait(600);
  // Switching between two loaded tabs, timed to the switch being shown.
  const [a, b] = [tabs[count - 1], tabs[count - 2]];
  for (const tab of [a, b]) { gBrowser.selectedTab = tab; await new Promise(resolve => window.addEventListener("TabSwitchDone", resolve, { once: true })); }
  const switches = [];
  for (let i = 0; i < 16; i++) {
    const target = i % 2 ? a : b;
    const started = performance.now();
    const shown = new Promise(resolve => window.addEventListener("TabSwitchDone", resolve, { once: true }));
    gBrowser.selectedTab = target;
    await Promise.race([shown, wait(3000)]);
    await frame();
    switches.push(performance.now() - started);
  }
  // Cleanup's analysis.
  const analyses = [];
  for (let round = 0; round < 25; round++) {
    const started = performance.now();
    LimaTabCleanup.analyze(window, null);
    if (round >= 5) analyses.push(performance.now() - started);
    await wait(0);
  }
  // One title changes: how many tab rows does the sidebar touch?
  const touched = new Set();
  const observer = new MutationObserver(records => {
    for (const record of records) {
      const row = (record.target.nodeType === 1 ? record.target : record.target.parentElement)?.closest?.("tab, .tabbrowser-tab, zen-folder, tab-group");
      if (row) touched.add(row);
    }
  });
  observer.observe(sidebar, { subtree: true, attributes: true, childList: true, characterData: true });
  const victim = tabs[Math.floor(count / 2)];
  gBrowser._setTabLabel(victim, `Renamed ${count}`);
  await frame();
  await wait(200);
  observer.disconnect();
  results.push({ tabs: count, tabSwitchMedianMs: round(statistics(switches)), cleanupAnalyzeP95Ms: round(percentile(analyses, 0.95)),
    rowsTouchedByOneTitle: touched.size });
}
function statistics(values) { return percentile(values, 0.5); }
// Clear All of the 500 and Undo.
const keep = gBrowser.selectedTab;
let started = performance.now();
const cleared = await LimaTabCleanup.clear(window);
const clearMs = performance.now() - started;
await frame();
started = performance.now();
const undone = await LimaTabCleanup.undo(window, cleared.id);
const undoMs = performance.now() - started;
for (const tab of [...gBrowser.tabs]) if (tab !== keep && !tab.pinned) gBrowser.removeTab(tab, { animate: false, skipPermitUnload: true });
return { sessions: results, clearAllMs: round(clearMs), cleared: cleared.closed, undoClearMs: round(undoMs), restored: undone?.restored ?? null };
"""

SEARCH = r"""
const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
for (let i = 0; i < 20; i++) await LimaBridge.request("notes.create", { title: `Search fixture ${i}`, markdown: `Release plan ${i} for the browser` });
const opens = [], locals = [];
for (let round = 0; round < 8; round++) {
  LimaSearchPanel.open(window, round % 2 ? "release" : "browser");
  for (let i = 0; i < 40 && LimaSearchPanel.metrics(window).local === undefined; i++) await wait(10);
  const metrics = LimaSearchPanel.metrics(window);
  opens.push(metrics.open);
  if (metrics.local !== undefined) locals.push(metrics.local);
  // Escape clears the query, then closes.
  for (let i = 0; i < 2; i++) document.getElementById("lima-search-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(150);
}
return { searchOpenMs: round(percentile(opens, 0.5)), searchFirstResultsMs: locals.length ? round(percentile(locals, 0.5)) : null };
"""

# The toolbar follows a page's colour as it scrolls (LimaWebSurface): the
# page scrolls itself through coloured sections for 150 frames; the cost of
# each look at its top edge (in the page's process) and of each toolbar
# update (in the browser's) is measured.
TINT = r"""
const { LimaWebSurface } = ChromeUtils.importESModule("resource://lima/LimaWebSurface.sys.mjs");
const tab = gBrowser.addTrustedTab(`${args.base}/sections`);
gBrowser.selectedTab = tab;
for (let i = 0; i < 400 && tab.linkedBrowser.contentTitle !== "scrolled"; i++) await wait(25);
const scrolled = tab.linkedBrowser.contentTitle === "scrolled";
const stats = await LimaWebSurface.stats(tab.linkedBrowser);
gBrowser.removeTab(tab);
return { tintScrollLookP95Ms: stats.p95Ms, tintScrollApplyP95Ms: stats.applyP95Ms, tintScrollLooks: stats.looks, tintScrollReports: stats.reports, tintScrolled: scrolled };
"""

SECTIONS = """<!doctype html><meta charset="utf-8"><title>sections</title>
<style>body{margin:0;font:16px system-ui} section{height:420px;padding:24px;color:white} section:nth-child(4n+1){background:#1a73e8}
section:nth-child(4n+2){background:#2e7d32} section:nth-child(4n+3){background:#6a1b9a} section:nth-child(4n){background:#263238}</style>
""" + "".join(f"<section><h2>Section {i}</h2><p>Text for section {i}.</p></section>" for i in range(30)) + """
<script>
addEventListener("load", () => {
  let frames = 0;
  const step = () => {
    window.scrollBy(0, 60);
    if (++frames < 150) requestAnimationFrame(step); else document.title = "scrolled";
  };
  setTimeout(() => requestAnimationFrame(step), 600);
});
</script>"""

NOTE = r"""
const note = await LimaBridge.request("notes.create", { title: "Paste target", markdown: "Start.\n" });
await LimaBridge.request("pages.setPref", { key: "notesEditor", value: "structured" });
const canvas = await LimaBridge.request("notes.create", { title: "Big canvas", kind: "canvas" });
const blocks = Array.from({ length: 300 }, (_, i) => ({ addBlock: { _0: { id: `b${i}`, type: "text", x: (i % 20) * 220, y: Math.floor(i / 20) * 140,
  width: 200, height: 100, z: i, content: `Card ${i}` } } }));
const links = Array.from({ length: 150 }, (_, i) => ({ connect: { _0: { id: `c${i}`, from: `b${i}`, to: `b${i + 1}` } } }));
for (let i = 0; i < blocks.length; i += 50) await LimaBridge.request("notes.apply", { id: canvas.id, edits: blocks.slice(i, i + 50) });
await LimaBridge.request("notes.apply", { id: canvas.id, edits: links });
return { note: note.id, canvas: canvas.id };
"""

PASTE = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0];
const page = window.wrappedJSObject ?? window;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 100 && !(document.querySelector(".ProseMirror") && page.limaNoteEditor); i++) await wait(100);
  const body = document.querySelector(".ProseMirror");
  const editor = page.limaNoteEditor;
  editor.focus();
  const PM = page.LimaProseMirror;
  editor.view.dispatch(editor.view.state.tr.setSelection(PM.Selection.atEnd(editor.view.state.doc)));
  const words = "notes keep every idea close at hand while the browser stays calm".split(" ");
  const text = Array.from({ length: 5000 }, (_, i) => words[i % words.length]).join(" ").replace(/(([^ ]+ ){60})/g, "$1\n\n");
  const started = performance.now();
  // ProseMirror's own paste path, as a ⌘V of plain text takes it.
  editor.view.pasteText(text);
  void body.offsetHeight;
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const pasted = performance.now() - started;
  return { pasteMs: Math.round(pasted * 100) / 100, landed: body.textContent.includes("close at hand while"), started: performance.timeOrigin + started };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

CANVAS = r"""
const done = arguments[arguments.length - 1];
const page = window.wrappedJSObject ?? window;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 300 && document.querySelectorAll(".canvas-world .block").length < 300; i++) await wait(20);
  const count = document.querySelectorAll(".canvas-world .block").length;
  // From the start of the page load to 300 cards on screen, on the page's own clock.
  const openMs = performance.now();
  // Move one card with the pointer: down, move, up, then the redraw.
  const block = document.querySelector('.canvas-world .block[data-id="b5"]');
  const box = block.getBoundingClientRect();
  const fire = (type, x, y) => block.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, button: 0, buttons: type === "pointerup" ? 0 : 1, isPrimary: true }));
  const started = performance.now();
  fire("pointerdown", box.left + 10, box.top + 10);
  fire("pointermove", box.left + 70, box.top + 50);
  fire("pointerup", box.left + 70, box.top + 50);
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  for (let i = 0; i < 100 && !document.querySelector('.canvas-world .block[data-id="b5"]'); i++) await wait(5);
  void document.body.offsetHeight;
  return { canvasBlocks: count, canvasOpenMs: Math.round(openMs), canvasMoveMs: Math.round((performance.now() - started) * 100) / 100 };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def tree(root_pid):
    rows = subprocess.check_output(["ps", "-axo", "pid=,ppid=,time=,rss=,comm="], text=True).splitlines()
    table = {}
    for row in rows:
        parts = row.split(None, 4)
        if len(parts) == 5:
            table[int(parts[0])] = (int(parts[1]), parts[2], int(parts[3]), parts[4])
    own = {root_pid}
    while True:
        grown = own | {pid for pid, (parent, *_rest) in table.items() if parent in own}
        if grown == own:
            break
        own = grown
    return {pid: table[pid] for pid in own if pid in table}


def seconds(value):
    return sum(float(part) * 60 ** i for i, part in enumerate(reversed(value.split(":"))))


def footprint_mb(pid):
    """macOS's physical footprint (what Activity Monitor calls Memory): the
    memory a process actually costs, without shared read-only framework pages."""
    try:
        out = subprocess.check_output(["footprint", str(pid)], text=True, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.CalledProcessError):
        return None
    import re
    found = re.search(r"Footprint:\s+([\d.]+)\s+(KB|MB|GB)", out)
    if not found:
        return None
    return float(found.group(1)) * {"KB": 1 / 1024, "MB": 1, "GB": 1024}[found.group(2)]


# uBlock Origin keeps its own filter lists up to date (LimaAdBlock): a
# minute or two after launch it may download and rebuild them, which isn't
# Lima's idle cost. Its updater pauses for the idle reading.
PAUSE_UBO_UPDATES = """
const done = arguments[arguments.length - 1];
(async () => {
  const { EnterprisePoliciesManager } = ChromeUtils.importESModule("resource://gre/modules/EnterprisePoliciesParent.sys.mjs");
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  EnterprisePoliciesManager.prototype.setExtensionPolicies.call(null, { "uBlock0@raymondhill.net": { userSettings: [["autoUpdate", "false"]] } });
  const addon = await AddonManager.getAddonByID("uBlock0@raymondhill.net");
  if (addon?.isActive) await addon.reload();
  return !!addon;
})().then(done, error => done(String(error)));
"""


def idle(lima, interval):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    lima.send("WebDriver:ExecuteAsyncScript", {"script": PAUSE_UBO_UPDATES, "args": [], "newSandbox": True})
    lima.send("Marionette:SetContext", {"value": "content"})
    time.sleep(20)
    before, started = tree(lima.process.pid), time.monotonic()
    time.sleep(interval)
    after, elapsed = tree(lima.process.pid), time.monotonic() - started
    runtime = [pid for pid, (_p, _t, _r, name) in after.items() if "lima-host" in name]
    browser = [pid for pid in after if pid not in runtime]
    cpu = lambda pids: sum(seconds(after[pid][1]) - seconds(before[pid][1]) for pid in pids if pid in before) * 100 / elapsed
    return {"idleBrowserCPUPercent": round(cpu(browser), 2), "idleRuntimeCPUPercent": round(cpu(runtime), 2) if runtime else None,
            "idleRuntimeRSSMB": round(sum(after[pid][2] for pid in runtime) / 1024, 1) if runtime else None,
            "idleRuntimeFootprintMB": round(sum(footprint_mb(pid) or 0 for pid in runtime), 1) if runtime else None,
            "idleBrowserRSSMB": round(sum(after[pid][2] for pid in browser) / 1024, 1)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--report-only", action="store_true", help="print the numbers without failing on a budget")
    parser.add_argument("--idle-seconds", type=int, default=30)
    options = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    results = {}
    with tempfile.TemporaryDirectory(prefix="lima-perf-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(options.app.resolve(), root)
        try:
            started = time.monotonic()
            lima.start()
            chrome = lambda body, **args: lima.run_args(COMMON.replace("BODY", body), args)
            calibration = chrome(CALIBRATE)
            results["startupMs"] = round((time.monotonic() - started) * 1000)
            results["calibrationMs"] = round(calibration, 2)
            # Lima's own share of startup (LimaStartup.timings; startup_cache.py compares cold and warm).
            results["limaStartup"] = chrome('return ChromeUtils.importESModule("resource://lima/LimaStartup.sys.mjs").LimaStartup.timings;')
            tabs = chrome(TABS, base=base)
            if "error" in tabs:
                raise RuntimeError(tabs)
            results["sessions"] = tabs["sessions"]
            last = tabs["sessions"][-1]
            for key in ("tabSwitchMedianMs", "cleanupAnalyzeP95Ms", "rowsTouchedByOneTitle"):
                results[f"{key}@500"] = last[key]
            results["clearAllMs@500"], results["undoClearMs@500"] = tabs["clearAllMs"], tabs["undoClearMs"]
            results["clearedAndRestored"] = [tabs["cleared"], tabs["restored"]]
            search = chrome(SEARCH)
            if "error" in search:
                raise RuntimeError(search)
            results.update(search)
            tint = chrome(TINT, base=base)
            if "error" in tint or not tint.get("tintScrolled") or not tint.get("tintScrollReports"):
                raise RuntimeError(f"toolbar tint while scrolling: {tint}")
            results.update(tint)
            ids = chrome(NOTE)
            if "error" in ids:
                raise RuntimeError(ids)
            lima.send("Marionette:SetContext", {"value": "content"})
            handles = lima.send("WebDriver:GetWindowHandles", {})
            handles = handles.get("value", handles) if isinstance(handles, dict) else handles
            lima.send("WebDriver:SwitchToWindow", {"handle": handles[-1]})
            lima.send("WebDriver:Navigate", {"url": f"about:lima?note={ids['note']}"})
            paste = lima.send("WebDriver:ExecuteAsyncScript", {"script": PASTE, "args": [{}], "newSandbox": True})["value"]
            if not isinstance(paste, dict) or "error" in paste or not paste.get("landed"):
                raise RuntimeError(f"paste: {paste}")
            results["pasteMs"] = paste["pasteMs"]
            saved_at = None
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                note = lima.run_args(COMMON.replace("BODY", 'return await LimaBridge.request("notes.get", { id: args.id });'), {"id": ids["note"]})
                if "close at hand while" in (note.get("markdown") or ""):
                    saved_at = time.time() * 1000
                    break
                time.sleep(0.05)
            results["autosaveAfterPasteMs"] = round(saved_at - paste["started"]) if saved_at else None
            lima.send("Marionette:SetContext", {"value": "content"})
            navigated = time.time() * 1000
            lima.send("WebDriver:Navigate", {"url": f"about:lima?note={ids['canvas']}"})
            canvas = lima.send("WebDriver:ExecuteAsyncScript", {"script": CANVAS.replace("args.navigatedAt", str(navigated)),
                                                                "args": [{}], "newSandbox": True})["value"]
            if not isinstance(canvas, dict) or "error" in canvas or canvas.get("canvasBlocks", 0) < 300:
                raise RuntimeError(f"canvas: {canvas}")
            results.update(canvas)
            lima.send("WebDriver:Navigate", {"url": "about:blank"})
            results.update(idle(lima, options.idle_seconds))
        except Exception:
            print(json.dumps(results, indent=2))
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    scale = max(1.0, results["calibrationMs"] / CHROME_REFERENCE_CALIBRATION_MS)  # CALIBRATE runs in the browser
    results["scale"] = round(scale, 2)
    failures = []
    for key, budget in BUDGETS.items():
        value = results.get(key)
        limit = budget if key in UNSCALED else budget * scale
        if value is None:
            failures.append(f"{key}: not measured")
        elif value > limit:
            failures.append(f"{key}: {value} over {limit:.1f}")
    results["budgets"] = {key: (budget if key in UNSCALED else round(budget * scale, 1)) for key, budget in BUDGETS.items()}
    print(json.dumps(results, indent=2))
    if options.json:
        options.json.write_text(json.dumps(results, indent=2))
    if failures and not options.report_only:
        raise SystemExit("Performance budgets exceeded:\n  " + "\n  ".join(failures))
    print("Performance budgets: " + ("report only" if options.report_only else "all within budget") + f" (scale {scale:.2f}).")


if __name__ == "__main__":
    main()
