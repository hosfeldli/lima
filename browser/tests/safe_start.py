#!/usr/bin/env python3
"""Safe start, error boundaries, feature flags and the remote switch, in packaged Lima.

The check proves:

- E1: a launch killed before startup finishes counts (the record in the
  profile says so), one killed after it finished doesn't; after two killed
  launches in a row the next one is a safe start: Lima's own steps are
  skipped, the window has no Lima sidebar, and a bar says "Lima's features
  are off after two failed starts" with Turn Back On and Send Report. Send
  Report opens Report Issue; Turn Back On brings everything back next launch;
- E14: a feature whose event handler keeps throwing is switched off: its
  handler stops running, Diagnostics lists it, a toast says so once, the
  sidebar keeps working, and Turn Back On restores it; a listener it
  removes by its own function is really removed;
- E8: Settings → About → Diagnostics and support → Features lists the
  flags; choosing Off for one turns it off on this Mac;
- E4: the signed switch (as the runtime hands it over) turns a feature off
  ahead of this Mac's override, an older serial is ignored, and the cleanup
  rules it names reach web content processes.

    python3 browser/tests/safe_start.py build/Lima.app
"""
import json
import os
from pathlib import Path
import signal
import sys
import tempfile
import time

from lima_fixture import Lima, run_script
from source_smoke import headless_args  # noqa: E402

STATUS = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
(async () => {
  const { LimaSafeStart, BAR } = ChromeUtils.importESModule("resource://lima/LimaSafeStart.sys.mjs");
  // Firefox 146+ (Zen 1.26b) renders a notification's buttons as <moz-button>.
  const BUTTONS = "button, moz-button";
  const { LimaStartup } = ChromeUtils.importESModule("resource://lima/LimaStartup.sys.mjs");
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  await wait(() => LimaSafeStart.finished);
  const bar = LimaSafeStart.safe ? await wait(() => win.gNotificationBox.getNotificationWithValue(BAR), 8000) : null;
  const buttons = bar ? [...(bar.buttonContainer ?? bar).querySelectorAll(BUTTONS)].map(button => button.label ?? button.textContent) : [];
  done({ safe: LimaSafeStart.safe, failures: LimaSafeStart.failures, skipped: LimaStartup.skipped, finished: LimaSafeStart.finished,
    limaWindow: win.document.documentElement.hasAttribute("lima-window"), bar: bar?.label ?? bar?.messageText?.textContent ?? null, buttons,
    record: LimaSafeStart.recordForTests() });
})().catch(error => done({ error: String(error) + error.stack }));
"""

SEND_REPORT = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
(async () => {
  const { BAR, LimaSafeStart } = ChromeUtils.importESModule("resource://lima/LimaSafeStart.sys.mjs");
  const BUTTONS = "button, moz-button";
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const bar = win.gNotificationBox.getNotificationWithValue(BAR);
  const send = [...(bar.buttonContainer ?? bar).querySelectorAll(BUTTONS)].find(button => (button.label ?? button.textContent) === "Send Report");
  send.click();
  const report = await wait(() => [...win.gBrowser.tabs].find(tab => tab.linkedBrowser.currentURI.spec.startsWith("about:lima")));
  const url = report?.linkedBrowser.currentURI.spec ?? null;
  LimaSafeStart.turnBackOn({ restart: false });
  done({ url, record: LimaSafeStart.recordForTests() });
})().catch(error => done({ error: String(error) + error.stack }));
"""

BOUNDARY = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 15000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
(async () => {
  const { LimaBoundary } = ChromeUtils.importESModule("resource://lima/LimaBoundary.sys.mjs");
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  LimaBoundary.resetForTests();
  let calls = 0, removed = 0, kept = 0;
  const removable = () => { removed++; };
  LimaBoundary.install(win, "test feature", () => {
    win.addEventListener("lima-test-event", () => { calls++; throw new Error("a failing handler"); });
    win.addEventListener("lima-test-event", removable);
    win.document.addEventListener("lima-test-event", () => { kept++; });
  });
  // The feature removes its own listener by the function it passed.
  win.removeEventListener("lima-test-event", removable);
  for (let i = 0; i < 7; i++) win.dispatchEvent(new win.Event("lima-test-event"));
  const off = LimaBoundary.list().map(item => item.feature);
  const toast = await wait(() => [...win.document.querySelectorAll(".lima-toast")].map(node => node.textContent).find(text => text.includes("test feature")), 3000);
  const callsWhenOff = calls;
  win.dispatchEvent(new win.Event("lima-test-event"));
  const afterOff = calls;
  LimaBoundary.turnOn("test feature");
  win.dispatchEvent(new win.Event("lima-test-event"));
  const afterOn = calls;
  // A new window doesn't install a switched-off feature.
  LimaBoundary.switchOff("other feature", new Error("x"), { quiet: true });
  let installed = false;
  LimaBoundary.install(win, "other feature", () => { installed = true; });
  const sidebar = !!win.document.querySelector(".lima-tabs-bar-clear, #lima-dock");
  const neverOff = LimaBoundary.switchOff("sidebar", new Error("x"), { quiet: true });
  LimaBoundary.resetForTests();
  done({ off, toast, callsWhenOff, afterOff, afterOn, removed, installed, sidebar, neverOff });
})().catch(error => done({ error: String(error) + error.stack }));
"""

FLAGS = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 150)); } return null; };
(async () => {
  const { LimaFlags, RULES_KEY } = ChromeUtils.importESModule("resource://lima/LimaFlags.sys.mjs");
  const { LimaUpdates } = ChromeUtils.importESModule("resource://lima/LimaUpdates.sys.mjs");
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const out = {};
  const tab = win.gBrowser.addTrustedTab("about:lima?view=integrations&section=about");
  win.gBrowser.selectedTab = tab;
  out.flagsBefore = LimaFlags.list().flags.map(flag => [flag.name, flag.enabled, flag.source]);
  out.macCode = LimaFlags.macCode();
  // This Mac's override, as Settings sets it.
  const { LimaReliability } = ChromeUtils.importESModule("resource://lima/LimaReliability.sys.mjs");
  await LimaReliability.action(win, "setFlag", { name: "slow-traces", value: false });
  out.overrideOff = LimaFlags.state("slow-traces");
  await LimaReliability.action(win, "setFlag", { name: "slow-traces", value: null });
  out.overrideCleared = LimaFlags.state("slow-traces");
  await LimaReliability.action(win, "setChannel", { channel: "beta" });
  out.betaOnBeta = LimaFlags.state("beta-preview");
  await LimaReliability.action(win, "setChannel", { channel: "stable" });
  // The remote switch, as the runtime hands over a verified switches.json.
  LimaFlags.resetForTests();
  LimaFlags.setOverride("known-site-fixes", true);
  LimaUpdates.statusForTests({ phase: "idle", switches: { schemaVersion: 1, serial: 5,
    features: { "known-site-fixes": "off", "beta-preview": { state: "on", macs: [out.macCode] } }, rules: ["search-clean/google/ads"] } });
  out.remoteOff = LimaFlags.state("known-site-fixes");
  out.remoteOnForThisMac = LimaFlags.state("beta-preview");
  out.sharedRules = Services.ppmm.sharedData.get(RULES_KEY);
  out.olderIgnored = !LimaFlags.setRemote({ schemaVersion: 1, serial: 4, features: {} }) && LimaFlags.state("known-site-fixes").enabled === false;
  out.selectors = LimaFlags.selectors("search-clean/google/ads", ["#tads"]);
  LimaFlags.setOverride("known-site-fixes", null);
  // Settings lists the flags (the page asks LimaParent's "reliability" action).
  out.page = await wait(() => tab.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec?.includes("section=about") ? true : null);
  out.status = await LimaReliability.action(win, "status", {});
  LimaFlags.resetForTests();
  done(out);
})().catch(error => done({ error: String(error) + error.stack }));
"""

PAGE = r"""
const done = arguments[arguments.length - 1];
const wait = async (test, ms = 20000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 150)); } return null; };
(async () => {
  for (const details of document.querySelectorAll("details")) details.open = true;
  const rows = await wait(() => document.querySelectorAll(".reliability-flags li[data-flag]").length ? document.querySelectorAll(".reliability-flags li[data-flag]") : null);
  const select = document.querySelector(".reliability-flags select[data-flag='slow-traces']");
  select.value = "off";
  select.dispatchEvent(new Event("change"));
  const after = await wait(() => document.querySelector(".reliability-flags li[data-flag='slow-traces'][data-state='off']"));
  select.value = "default";
  select.dispatchEvent(new Event("change"));
  const back = await wait(() => document.querySelector(".reliability-flags li[data-flag='slow-traces'][data-state='on']"));
  done({ rows: rows ? [...rows].map(row => row.dataset.flag) : [], mac: document.querySelector(".reliability-mac")?.textContent ?? null,
    off: !!after, back: !!back, offList: document.querySelector(".reliability-off")?.textContent ?? null });
})().catch(error => done({ error: String(error) + error.stack }));
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:1500]}")


def kill_before_startup_finished(lima):
    """Starts Lima and kills it the moment its launch record says pending."""
    record = lima.profile / "lima-launches.json"
    before = record.read_text() if record.exists() else ""
    lima.log = (lima.root / "browser.log").open("ab")
    import subprocess
    process = subprocess.Popen([lima.app / "Contents/MacOS/lima", "-profile", lima.profile, "-no-remote", *headless_args()],
                               env=lima.environment, stdout=lima.log, stderr=lima.log)
    deadline = time.time() + 60
    while time.time() < deadline:
        try:
            text = record.read_text()
            if text != before and json.loads(text).get("pending"):
                break
        except (OSError, ValueError):
            pass
        time.sleep(0.01)
    process.send_signal(signal.SIGKILL)
    process.wait(timeout=30)
    return json.loads(record.read_text())


def settings_tab(lima, marker):
    handles = lima.send("WebDriver:GetWindowHandles", {})
    handles = handles["value"] if isinstance(handles, dict) else handles
    lima.send("Marionette:SetContext", {"value": "content"})
    for handle in handles:
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        url = lima.send("WebDriver:GetCurrentURL", {})
        url = url["value"] if isinstance(url, dict) else url
        if url.startswith("about:lima") and marker in url:
            return handle
    raise RuntimeError(f"no Settings tab with {marker}")


def chrome(lima, script, args=None):
    result = run_script(lima.send, "chrome", script, [args] if args is not None else [])
    print(json.dumps(result, indent=1)[:3000])
    if isinstance(result, dict) and "error" in result:
        raise RuntimeError(result["error"])
    return result


def main(app):
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-safe-start-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            # A normal launch finishes and leaves nothing pending.
            lima.start()
            normal = chrome(lima, STATUS)
            check(normal, problems, not normal["safe"] and normal["finished"] and normal["limaWindow"], "a normal launch should be a normal start")
            check(normal, problems, normal["record"]["pending"] is False and normal["record"]["failures"] == 0, "a finished launch shouldn't be pending")

            boundary = chrome(lima, BOUNDARY)
            check(boundary, problems, "test feature" in boundary["off"], "a feature failing again and again should be switched off")
            check(boundary, problems, boundary["callsWhenOff"] == 5 and boundary["afterOff"] == 5, "a switched-off feature's handler shouldn't run")
            check(boundary, problems, boundary["afterOn"] == 6, "Turn Back On should run it again")
            check(boundary, problems, boundary["toast"] and "switched off" in boundary["toast"], "a toast should say it was switched off")
            check(boundary, problems, boundary["removed"] == 0, "a listener the feature removed should be gone")
            check(boundary, problems, not boundary["installed"], "a switched-off feature shouldn't install in a window")
            check(boundary, problems, boundary["sidebar"] and boundary["neverOff"] is False, "the sidebar keeps working and is never switched off")

            flags = chrome(lima, FLAGS)
            check(flags, problems, flags["overrideOff"] == {"enabled": False, "source": "override"}, "this Mac's override should turn a flag off")
            check(flags, problems, flags["overrideCleared"]["source"] == "default", "Automatic should follow the default again")
            check(flags, problems, flags["betaOnBeta"] == {"enabled": True, "source": "beta"}, "the beta channel should turn beta flags on")
            check(flags, problems, flags["remoteOff"] == {"enabled": False, "source": "remote"}, "the remote switch should win over this Mac's override")
            check(flags, problems, flags["remoteOnForThisMac"] == {"enabled": True, "source": "remote"}, "the switch should turn a feature on for this Mac")
            check(flags, problems, flags["sharedRules"] == ["search-clean/google/ads"] and flags["selectors"] == [], "switched-off rules should reach content")
            check(flags, problems, flags["olderIgnored"], "an older serial should be ignored")
            check(flags, problems, len(flags["status"]["flags"]) >= 8, "the status should list the flags")

            settings_tab(lima, "section=about")
            page = run_script(lima.send, "content", PAGE)
            print(json.dumps(page, indent=1))
            check(page, problems, "slow-traces" in page.get("rows", []) and page.get("off") and page.get("back"),
                  "Settings → Features should list the flags and change one")
            check(page, problems, page.get("mac") and len(page["mac"]) == 8, "Settings should show this Mac's code")
            lima.quit()

            # Killed after startup finished: not a failed start.
            lima.start()
            chrome(lima, STATUS)
            lima.process.send_signal(signal.SIGKILL)
            lima.process.wait(timeout=30)
            lima.connection.close()

            # Killed twice before startup finished.
            first = kill_before_startup_finished(lima)
            second = kill_before_startup_finished(lima)
            print("killed while starting:", first, second)
            check(second, problems, second["failures"] == 1 and second["pending"], "the second killed launch should see one failure")

            lima.start()
            safe = chrome(lima, STATUS)
            check(safe, problems, safe["safe"] and safe["failures"] == 2, "two killed launches should make the next a safe start")
            check(safe, problems, not safe["limaWindow"], "a safe start's window shouldn't get Lima's sidebar")
            check(safe, problems, any("site health" in step for step in safe["skipped"]), "a safe start should skip Lima's own steps")
            check(safe, problems, not any(step.startswith(("app lock", "key store", "vault")) for step in safe["skipped"]),
                  "a safe start keeps the lock, the key store and the vault")
            check(safe, problems, safe["bar"] and "features are off after two failed starts" in safe["bar"], "the bar should say why")
            check(safe, problems, safe["buttons"] == ["Turn Back On", "Send Report"], "the bar should offer Turn Back On and Send Report")
            sent = chrome(lima, SEND_REPORT)
            check(sent, problems, sent["url"] and sent["url"].startswith("about:lima"), "Send Report should open Report Issue")
            check(sent, problems, sent["record"]["safe"] is False and sent["record"]["failures"] == 0, "Turn Back On should clear the safe start")
            lima.quit()

            lima.start()
            back = chrome(lima, STATUS)
            check(back, problems, not back["safe"] and back["limaWindow"], "after Turn Back On the next launch should be normal")
            lima.quit()
        finally:
            try:
                lima.shut_down()
            except Exception:  # noqa: BLE001
                pass
    if problems:
        print("\n".join(["FAIL"] + problems))
        return 1
    print("OK: safe start, error boundaries, feature flags and the remote switch")
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app")))
