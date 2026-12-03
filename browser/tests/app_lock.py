#!/usr/bin/env python3
"""Require a PIN to open Lima: the lock screen hides everything until the PIN.

Sets a PIN the way Settings does, locks Lima, and checks the lock covers the
window, hides the sidebar and pages, disables the menus, swallows ⌘T and ⌃⌘H,
refuses a wrong PIN with a clear message, keeps connected apps out, and
unlocks with the right PIN. Then restarts Lima and checks it opens locked,
and turns the PIN off.

    python3 browser/tests/app_lock.py build/Lima.app [screenshot-folder]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima

COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (test()) return true;
  return !!test();
}
const { LimaAppLock } = ChromeUtils.importESModule("resource://lima/LimaAppLock.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(window);
function press(key, modifiers = []) {
  const names = { meta: ["Meta", "MetaLeft"], ctrl: ["Control", "ControlLeft"] };
  for (const name of modifiers) tip.keydown(new KeyboardEvent("", { key: names[name][0], code: names[name][1] }));
  const event = new KeyboardEvent("", { key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0) });
  tip.keydown(event);
  tip.keyup(event);
  for (const name of [...modifiers].reverse()) tip.keyup(new KeyboardEvent("", { key: names[name][0], code: names[name][1] }));
}
const lockState = () => {
  const lock = document.getElementById("lima-lock");
  const browser = document.getElementById("browser");
  return {
    shown: !!lock,
    attribute: document.documentElement.getAttribute("lima-locked"),
    covers: lock ? lock.getBoundingClientRect().width >= window.innerWidth - 1 && lock.getBoundingClientRect().height >= window.innerHeight - 1 : false,
    behind: browser ? getComputedStyle(browser.closest("body > *") ?? browser).visibility : null,
    menusDisabled: [...(document.getElementById("main-menubar")?.children ?? [])].filter(menu => menu.getAttribute("disabled") === "true").length,
    message: lock?.querySelector(".lima-lock-message")?.textContent ?? null,
    focused: document.activeElement?.classList?.contains("lima-lock-pin") ?? false,
  };
};
async function enterPIN(pin) {
  const lock = document.getElementById("lima-lock");
  const input = lock.querySelector(".lima-lock-pin");
  input.value = pin;
  lock.querySelector(".lima-lock-unlock").click();
  await until(() => !document.getElementById("lima-lock") || lock.querySelector(".lima-lock-message").textContent, 8000);
}
"""

FIRST = COMMON + r"""
(async () => {
  await until(() => window.limaAttached, 30000);
  const result = {};
  result.unlockedAtStart = !document.getElementById("lima-lock");
  result.set = await LimaAppLock.manage(window, "setPIN", { pin: "2468" });
  result.pref = Services.prefs.getBoolPref("lima.lock.enabled", false);
  result.commandAvailable = !!ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs").getCommand?.("lock-lima");
  const tabs = gBrowser.tabs.length;
  LimaAppLock.lockAll();
  await until(() => document.getElementById("lima-lock"));
  await wait(300);
  result.locked = lockState();
  result.runtimeLocked = (await LimaBridge.request("security.lock.status")).locked;
  press("t", ["meta"]);
  press("h", ["meta", "ctrl"]);
  await wait(400);
  result.keys = { tabs: gBrowser.tabs.length - tabs, censor: ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs").LimaCensor.on };
  result.keysSwallowed = gBrowser.tabs.length === tabs &&
    !ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs").LimaCensor.on;
  await enterPIN("1111");
  result.wrong = lockState();
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

UNLOCK = COMMON + r"""
(async () => {
  await enterPIN("2468");
  await wait(200);
  return { after: lockState(), runtimeLocked: (await LimaBridge.request("security.lock.status")).locked };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

RESTARTED = COMMON + r"""
(async () => {
  await until(() => document.getElementById("lima-lock"), 30000);
  const atLaunch = lockState();
  await until(() => window.limaAttached, 30000);
  await enterPIN("2468");
  const unlocked = lockState();
  const off = await LimaAppLock.manage(window, "disable", { pin: "2468" });
  return { atLaunch, unlocked, off, pref: Services.prefs.getBoolPref("lima.lock.enabled", true) };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


THEME = r"""
const done = arguments[arguments.length - 1];
Services.prefs.setStringPref("lima.theme", THEME_VALUE);
setTimeout(() => done(document.documentElement.getAttribute("lima-theme")), 500);
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-lock-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            first = lima.run(FIRST)
            if shots and "error" not in first:
                for theme in ("light", "dark"):
                    lima.run(THEME.replace("THEME_VALUE", json.dumps(theme)))
                    (Path(shots) / f"app-lock-{theme}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                lima.run(THEME.replace("THEME_VALUE", json.dumps("system")))
            unlock = lima.run(UNLOCK)
            lima.quit()
            lima.start()
            restarted = lima.run(RESTARTED)
            result = {"first": first, "unlock": unlock, "restarted": restarted}
            problems = []
            if "error" in first or "error" in restarted or "error" in unlock:
                problems.append("a step failed")
            else:
                locked = first["locked"]
                if not (first["unlockedAtStart"] and first["set"].get("enabled") and first["pref"] and first["commandAvailable"]):
                    problems.append("setting the PIN")
                if not (locked["shown"] and locked["attribute"] == "true" and locked["covers"] and locked["behind"] == "hidden"
                        and locked["menusDisabled"] > 3 and locked["focused"]):
                    problems.append(f"lock screen: {locked}")
                if first["runtimeLocked"] is not True:
                    problems.append("the runtime (and so MCP) should be locked")
                if not first["keysSwallowed"]:
                    problems.append("⌘T or ⌃⌘H reached Lima behind the lock")
                if not (first["wrong"]["shown"] and "Wrong PIN" in (first["wrong"]["message"] or "")):
                    problems.append(f"wrong PIN: {first['wrong']}")
                if unlock["after"]["shown"] or unlock["after"]["attribute"] or unlock["after"]["menusDisabled"] or unlock["runtimeLocked"]:
                    problems.append(f"unlock: {unlock}")
                if not (restarted["atLaunch"]["shown"] and restarted["atLaunch"]["behind"] == "hidden"):
                    problems.append(f"Lima should open locked: {restarted['atLaunch']}")
                if restarted["unlocked"]["shown"] or restarted["off"].get("enabled") or restarted["pref"]:
                    problems.append(f"unlock after restart or turning off: {restarted}")
            if problems:
                print(json.dumps(result, indent=1))
                raise RuntimeError("\n".join(problems))
            print(json.dumps(result, indent=1))
            print("Lima locked behind its PIN, swallowed shortcuts, refused a wrong PIN, opened locked after a restart, and unlocked with the right PIN.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
