#!/usr/bin/env python3
"""Measure cleanup analysis against 10, 50, 200 and 500 Gecko tabs."""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima


BENCHMARK = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const hosts = ["github.com", "amazon.com", "docs.swift.org", "example.com"];
  const tabs = [];
  const result = [];
  for (const count of [10, 50, 200, 500]) {
    while (tabs.length < count) {
      const page = Math.floor(tabs.length / 3);
      const url = "https://" + hosts[page % hosts.length] + "/test/" + page + "?item=2#section";
      const tab = gBrowser.addTab(url, { triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, skipAnimation: true });
      tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
      tabs.push(tab);
    }
    await wait(750);
    const samples = [];
    for (let round = 0; round < 45; round++) {
      const start = performance.now();
      const { total } = LimaTabCleanup.analyze(window, null);
      const elapsed = performance.now() - start;
      if (total < count) throw new Error("The fixture did not include all tabs.");
      if (round >= 5) samples.push(elapsed);
      await wait(0);
    }
    samples.sort((a, b) => a - b);
    result.push({ tabs: count, medianMs: samples[19], p95Ms: samples[37] });
  }
  return result;
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-cleanup-benchmark-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            result = lima.run(BENCHMARK)
            print(json.dumps(result, indent=2))
            if not isinstance(result, list) or len(result) != 4:
                raise RuntimeError("Could not complete the cleanup benchmark")
            # The Lima 6 budget: under 100 ms at 500 tabs.
            if result[3]["p95Ms"] >= 100:
                raise RuntimeError("Cleanup analysis exceeded the 100 ms budget at 500 tabs")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
