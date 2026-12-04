#!/usr/bin/env python3
"""The hang watchdog in packaged Lima: a stuck main thread leaves a report.

Turns on main-thread sampling, then runs a Lima command whose work keeps
the main thread busy for 13 seconds (longer than the 10-second limit). The
runtime, which pings every 2 seconds, saves a hang report; once the main
thread is free the browser adds the work that was running, with its stack,
and the sampled JavaScript frames. Checks the report names the command and
no page, lists it in Settings → Help, and that it stays in the test's own
log folder (never uploaded).

    python3 browser/tests/hang_watchdog.py build/Lima.app [screenshot-folder]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script

FREEZE = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 300 && !window.limaAttached; i++) await wait(100);
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const { LimaHangWatch, SAMPLE_PREF } = ChromeUtils.importESModule("resource://lima/LimaHangWatch.sys.mjs");
  for (let i = 0; i < 150 && !(await LimaBridge.request("diagnostics.hangs").catch(() => null)); i++) await wait(100);
  Services.prefs.setBoolPref(SAMPLE_PREF, true);
  const sampling = !!Services.profiler?.IsActive?.();
  // A few seconds of answered pings first: no report.
  gBrowser.selectedTab = gBrowser.addTab("data:text/html,<title>Private plan for Ana</title>",
    { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await wait(5000);
  const before = await LimaBridge.request("diagnostics.hangs");
  // A command that never yields for 13 s.
  function spinTheMainThread() {
    const end = Date.now() + 13000;
    let n = 0;
    while (Date.now() < end) n += Math.sqrt(n + 1);
    return n;
  }
  await LimaHangWatch.track("test-freeze", async () => spinTheMainThread());
  // Free again: the next ping is answered and the details are added.
  let reports = [];
  for (let i = 0; i < 100; i++) {
    reports = await LimaBridge.request("diagnostics.hangs");
    if (reports[0]?.browser) break;
    await wait(200);
  }
  return { sampling, before: before.length, reports };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

SETTINGS = r"""
const [theme, done] = [arguments[0], arguments[arguments.length - 1]];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  Services.prefs.setStringPref("lima.theme", theme);
  let tab = [...gBrowser.tabs].find(tab => tab.linkedBrowser.currentURI.spec.startsWith("about:lima?view=integrations"));
  if (!tab) {
    tab = gBrowser.addTab("about:lima?view=integrations&section=help", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    await wait(2500);
  }
  gBrowser.selectedTab = tab;
  await wait(800);
  return true;
})().then(done, error => done({ error: String(error) }));
"""

READ_SETTINGS = r"""
const done = arguments[arguments.length - 1];
const list = document.querySelector(".freeze-list");
done({ text: list?.textContent ?? null, sample: !!document.querySelector(".freeze-list ~ label input")?.checked });
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-hang-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 800})
            result = lima.run(FREEZE)
            problems = []
            if "error" in result:
                problems.append(result["error"])
            else:
                reports = result["reports"]
                report = reports[0] if reports else {}
                text = json.dumps(report)
                if result["before"] != 0:
                    problems.append("a report was saved while Lima was answering")
                if len(reports) != 1:
                    problems.append(f"expected one report, got {len(reports)}")
                if report.get("state") != "recovered" or not (10 <= report.get("recoveredAfter", 0) <= 30):
                    problems.append(f"the report should say Lima recovered after about 13 s: {report.get('state')} {report.get('recoveredAfter')}")
                if not (report.get("lima") and report.get("macOS") and report.get("mac")):
                    problems.append("the report should name the Lima and macOS versions and the Mac")
                running = (report.get("browser") or {}).get("running") or []
                if not running or running[0].get("name") != "test-freeze" or not running[0].get("stack"):
                    problems.append(f"the browser should list the running command with its stack: {running}")
                if not any(action.get("name") == "test-freeze" for action in report.get("lastActions", [])):
                    problems.append("the last actions should name the command")
                if "Ana" in text or "data:text" in text:
                    problems.append("the report must not carry page titles or addresses")
                cpu = (report.get("browserProcess") or {}).get("cpuPercent")
                if cpu is None:
                    problems.append("the report should say how busy the browser was")
                saved = list((Path(folder) / "logs" / "Hangs").glob("hang-*.json"))
                if len(saved) != 1:
                    problems.append(f"the report should be in the test's own log folder: {saved}")
            lima.send("Marionette:SetContext", {"value": "chrome"})
            for theme in ("light", "dark"):
                run_script(lima.send, "chrome", SETTINGS, [theme])
                if shots:
                    lima.send("Marionette:SetContext", {"value": "chrome"})
                    (Path(shots) / f"freeze-reports-{theme}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
            handles = lima.send("WebDriver:GetWindowHandles", {})
            handles = handles["value"] if isinstance(handles, dict) else handles
            lima.send("Marionette:SetContext", {"value": "content"})
            shown = None
            for handle in handles:
                lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                url = lima.send("WebDriver:GetCurrentURL", {})
                url = url["value"] if isinstance(url, dict) else url
                if url.startswith("about:lima?view=integrations"):
                    shown = run_script(lima.send, "content", READ_SETTINGS)
                    break
            if not shown or "seconds" not in (shown.get("text") or "") or not shown.get("sample"):
                problems.append(f"Settings → Help should list the freeze: {shown}")
            print(json.dumps({"result": result, "settings": shown}, indent=1)[:6000])
            if problems:
                raise RuntimeError("\n".join(problems))
            print("A 13-second freeze left one local report naming the command, its stack and how busy Lima was, listed in Settings → Help.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
