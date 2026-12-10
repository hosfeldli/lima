#!/usr/bin/env python3
"""Lima's modules in Gecko's startup cache (roadmap G1).

Gecko keeps compiled scripts (the ScriptPreloader's scriptCache.bin and the
startupCache) only for modules inside its omni.ja archives; a module read
from a plain folder is parsed again at every launch. The repack puts Lima's
modules, actors and styles in the GRE omni.ja (browser/scripts/pack_lima_omni.py).

Launches one profile cold (empty caches), then warm several times, and
reports per launch:
  - Lima's own startup (LimaStartup.timings: init, and attaching the first
    window), most of which is loading Lima's modules;
  - loading Lima's ~80 pure ui modules that startup doesn't touch (870 KB of
    JavaScript), in wall time and in the parent process's CPU time, which
    the machine's load barely moves;
  - Gecko's sessionRestored milestone (since process start).
Checks that resource://lima resolves inside omni.ja, that the warm module
load is faster than the cold one, and that warm launches aren't slower.

  python3 browser/tests/startup_cache.py build/Lima.app [--warm 3] [--report-only]
"""
import argparse
import json
from pathlib import Path
import statistics
import sys
import tempfile

from lima_fixture import Lima

UI = Path(__file__).resolve().parents[1] / "overlay/lima/ui"

MILESTONES = r"""
const done = arguments[arguments.length - 1];
const modules = arguments[0].modules;
(async () => {
  for (let i = 0; i < 200 && !window.limaAttached; i++) await new Promise(resolve => window.setTimeout(resolve, 50));
  for (let i = 0; i < 200 && !Services.startup.getStartupInfo().sessionRestored; i++) {
    await new Promise(resolve => window.setTimeout(resolve, 50));
  }
  const info = Services.startup.getStartupInfo();
  const since = name => info[name] ? Math.round(info[name] - info.process) : null;
  const resolved = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler)
    .resolveURI(Services.io.newURI("resource://lima/LimaStartup.sys.mjs"));
  const { LimaStartup } = ChromeUtils.importESModule("resource://lima/LimaStartup.sys.mjs");
  // Lima's ui modules startup hasn't loaded: wall and CPU time to load them.
  const urls = modules.map(name => `resource://lima/ui/${name}`).filter(url => !Cu.isESModuleLoaded(url));
  const cpu = async () => (await ChromeUtils.requestProcInfo()).cpuTime / 1e6;
  const cpuBefore = await cpu();
  const started = Date.now();
  let failed = 0;
  for (const url of urls) { try { ChromeUtils.importESModule(url); } catch { failed++; } }
  const wall = Date.now() - started;
  const cpuMs = (await cpu()) - cpuBefore;
  return { sessionRestored: since("sessionRestored"), limaInitMs: LimaStartup.timings.initMs,
           limaFirstAttachMs: LimaStartup.timings.firstAttachMs, uiModules: urls.length, uiFailed: failed,
           uiLoadMs: wall, uiLoadCpuMs: Math.round(cpuMs), resolved, failures: LimaStartup.failures };
})().then(done, error => done({ error: String(error) }));
"""

KEYS = ("sessionRestored", "limaInitMs", "limaFirstAttachMs", "uiLoadMs", "uiLoadCpuMs")


def launch(lima, modules):
    lima.start()
    value = lima.run_args(MILESTONES, {"modules": modules})
    if not isinstance(value, dict) or "error" in value:
        raise RuntimeError(f"startup info: {value}")
    lima.quit()
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("--warm", type=int, default=3)
    parser.add_argument("--report-only", action="store_true")
    options = parser.parse_args()
    modules = sorted(path.name for path in UI.glob("*.sys.mjs"))
    results = {}
    with tempfile.TemporaryDirectory(prefix="lima-startup-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(options.app.resolve(), root)
        try:
            cold = launch(lima, modules)
            warm = [launch(lima, modules) for _ in range(options.warm)]
        finally:
            if getattr(lima, "process", None) is not None and lima.process.poll() is None:
                lima.shut_down()
    results["resolved"] = cold["resolved"]
    results["uiModules"] = cold["uiModules"]
    for key in KEYS:
        values = [run[key] for run in warm if run.get(key) is not None]
        results[f"{key}Cold"] = cold.get(key)
        results[f"{key}WarmMedian"] = statistics.median(values) if values else None
    print(json.dumps(results, indent=2))
    failures = []
    if "/omni.ja!/lima/" not in results["resolved"]:
        failures.append(f"resource://lima isn't in omni.ja: {results['resolved']}")
    # Every startup step works from omni.ja (branding, chrome registration...).
    for run in [cold, *warm]:
        if run.get("failures"):
            failures.append(f"startup steps failed: {run['failures']}")
            break
    if cold["uiFailed"]:
        failures.append(f"{cold['uiFailed']} ui modules failed to load")
    if results["uiLoadCpuMsWarmMedian"] is None or results["uiLoadCpuMsWarmMedian"] > results["uiLoadCpuMsCold"] * 0.8:
        failures.append(f"warm module load ({results['uiLoadCpuMsWarmMedian']} ms CPU) isn't faster than cold ({results['uiLoadCpuMsCold']} ms)")
    for key in ("limaInitMs", "limaFirstAttachMs"):
        warm_value, cold_value = results[f"{key}WarmMedian"], results[f"{key}Cold"]
        if warm_value is None or cold_value is None:
            failures.append(f"{key} wasn't measured")
        elif warm_value > cold_value * 1.25 + 10:
            failures.append(f"{key}: warm launch ({warm_value} ms) slower than cold ({cold_value} ms)")
    if failures and not options.report_only:
        raise SystemExit("Startup cache:\n  " + "\n  ".join(failures))
    print("Startup cache: " + ("report only" if options.report_only else "Lima's modules load from Gecko's startup cache"))


if __name__ == "__main__":
    sys.exit(main())
