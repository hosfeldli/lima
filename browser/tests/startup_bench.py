#!/usr/bin/env python3
"""Measure Lima's cold start, a restored session's start and idle CPU.

    python3 browser/tests/startup_bench.py build/Lima.app [--tabs 60] [--folders 6] [--idle-seconds 15]

1. Cold start: a new profile. Reports when the window painted and when the
   sidebar and Lima's runtime were ready, in ms after the process started.
2. Restored start: the same profile reopened after you left it with N tabs
   spread over M folders (and a few loose tabs). Reports the same times plus
   when every tab was back in the sidebar.
3. Idle CPU: the browser and every process it started (content processes,
   lima-host), sampled while nothing happens for --idle-seconds. Lima never
   polls or records in the background, so this should stay near zero.

Replaces sidebar-bench.py, which seeded Lima 5 workspaces through the retired
workspace.create call. cleanup_benchmark.py measures Cleanup's analysis and
source_smoke.py checks that startup works; neither measures start time or
idle CPU. Budgets are loose (a busy Mac runs several builds at once); the
numbers are what matters when comparing two builds.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima, run_script


READY = r"""
const [expected] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const info = Services.startup.getStartupInfo();
  const since = date => date ? Math.round(date.getTime() - info.process.getTime()) : null;
  await gZenWorkspaces.promiseInitialized;
  const sidebar = Date.now();
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  await LimaBridge.request("host.hello");
  const runtime = Date.now();
  const tabs = () => gBrowser.tabs.filter(tab => !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-essential")
    && tab.linkedBrowser?.currentURI?.spec !== "about:blank" || tab.hasAttribute("pending")).length;
  const folders = () => document.querySelectorAll("zen-folder").length;
  for (let i = 0; i < 300 && expected && (tabs() < expected.tabs || folders() < expected.folders); i++) await sleep(100);
  const restored = Date.now();
  // When the sidebar first showed rows: the rows kept at the last quit
  // (LimaFirstPaint), or the real ones when there was nothing to stand in.
  const firstRows = window.limaFirstRowsAt ? Math.round(window.limaFirstRowsAt - info.process.getTime()) : null;
  done({
    firstRowsMs: firstRows ?? Math.round(restored - info.process.getTime()),
    keptRowsShown: !!window.limaFirstRowsPlaceholder,
    firstPaintMs: since(info.firstPaint),
    sessionRestoredMs: since(info.sessionRestored),
    sidebarReadyMs: Math.round(sidebar - info.process.getTime()),
    runtimeReadyMs: Math.round(runtime - info.process.getTime()),
    restoredMs: expected ? Math.round(restored - info.process.getTime()) : null,
    tabs: tabs(), folders: folders(),
  });
})().catch(error => done({ error: String(error), stack: error.stack }));
"""

# N tabs over M folders, a few loose; lazy so seeding doesn't load pages.
SEED = r"""
const [count, folderCount] = arguments;
const done = arguments[arguments.length - 1];
(async () => {
  Services.prefs.setIntPref("browser.startup.page", 3);
  Services.prefs.setBoolPref("lima.welcome.finished", true);
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const space = gZenWorkspaces.activeWorkspace;
  const add = i => {
    const tab = gBrowser.addTab(`https://example.com/bench/${i}`, { triggeringPrincipal: principal, createLazyBrowser: true,
      inBackground: true, skipAnimation: true, title: `Benchmark page ${i}` });
    tab.setAttribute("zen-workspace-id", space);
    return tab;
  };
  const perFolder = Math.floor(count * 0.8 / Math.max(1, folderCount));
  let next = 0;
  for (let f = 0; f < folderCount; f++) {
    const tabs = Array.from({ length: perFolder }, () => add(next++));
    gZenFolders.createFolder(tabs, { label: `Benchmark ${f + 1}`, workspaceId: space });
  }
  while (next < count) add(next++);
  await new Promise(resolve => setTimeout(resolve, 1500));
  // Quitting writes the session.
  done({ tabs: next, folders: document.querySelectorAll("zen-folder").length });
})().catch(error => done({ error: String(error), stack: error.stack }));
"""


def cpu_seconds(pid):
    """CPU time of `pid` and every process it started, in seconds."""
    rows = subprocess.check_output(["ps", "-axo", "pid=,ppid=,time="], text=True).splitlines()
    processes = {int(p): (int(parent), duration) for p, parent, duration in (row.split() for row in rows)}
    own = {pid}
    while True:
        expanded = own | {p for p, (parent, _) in processes.items() if parent in own}
        if expanded == own:
            break
        own = expanded
    return sum(sum(float(part) * 60 ** i for i, part in enumerate(reversed(processes[p][1].split(":"))))
               for p in own if p in processes)


def idle_cpu(lima, seconds):
    time.sleep(3)  # let startup work settle
    started, before = time.monotonic(), cpu_seconds(lima.process.pid)
    time.sleep(seconds)
    return round((cpu_seconds(lima.process.pid) - before) * 100 / (time.monotonic() - started), 2)


def checked(result):
    if not isinstance(result, dict) or "error" in result:
        raise RuntimeError(f"Benchmark script failed: {result}")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("app", type=Path)
    parser.add_argument("--tabs", type=int, default=60)
    parser.add_argument("--folders", type=int, default=6)
    parser.add_argument("--idle-seconds", type=int, default=15)
    args = parser.parse_args()
    if not 1 <= args.tabs <= 500 or not 0 <= args.folders <= 40 or not 5 <= args.idle_seconds <= 120:
        parser.error("Choose 1 to 500 tabs, 0 to 40 folders and 5 to 120 idle seconds.")
    with tempfile.TemporaryDirectory(prefix="lima-startup-bench-", dir="/tmp") as folder:
        lima = Lima(args.app.resolve(), Path(folder))
        report = {"app": str(args.app)}
        try:
            lima.start()
            report["cold"] = checked(run_script(lima.send, "chrome", READY, [None]))
            report["seeded"] = checked(run_script(lima.send, "chrome", SEED, [args.tabs, args.folders]))
            lima.quit()
            lima.start()
            expected = {"tabs": args.tabs, "folders": args.folders}
            report["restored"] = checked(run_script(lima.send, "chrome", READY, [expected]))
            report["restored"]["idleCPUPercent"] = idle_cpu(lima, args.idle_seconds)
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
        print(json.dumps(report, indent=2), flush=True)
        restored = report["restored"]
        if restored["tabs"] < args.tabs or restored["folders"] < args.folders:
            raise SystemExit(f"The session didn't come back: {restored['tabs']} tabs, {restored['folders']} folders")
        # Instant first paint: the kept rows show before the session is back.
        if not restored.get("keptRowsShown"):
            raise SystemExit("The sidebar's kept rows didn't show on restore")
        # Loose budgets: a regression this large is a real one, even on a busy Mac.
        if restored["idleCPUPercent"] > 10:
            raise SystemExit(f"Idle CPU {restored['idleCPUPercent']}% is over the 10% budget")


if __name__ == "__main__":
    sys.exit(main())
