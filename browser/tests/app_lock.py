#!/usr/bin/env python3
"""Require a PIN to open Lima: the lock screen hides everything until the PIN.

Sets a PIN the way Settings does (only 4 digits are accepted), locks Lima,
and checks the lock covers the window, hides the sidebar and pages, disables
the menus, swallows ⌘T and ⌃⌘H, and shows the PIN as four empty dots over a
hidden field (never the digits). Typing a wrong PIN, with no Return, shakes
and clears the dots with a clear message; a paste with letters is refused;
connected apps stay out; typing the right 4 digits unlocks at once. Then
restarts Lima, checks it opens locked, that wrong PINs make you wait, and
unlocks through Lima's unlock card (stood in for by the test runtime: "Use
PIN" keeps the dots, Touch ID unlocks and ends the wait), and turns the PIN
off. Real Touch ID in the card needs a person.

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
    dots: lock?.querySelectorAll(".lima-pin-dot").length ?? 0,
    filled: lock?.querySelectorAll(".lima-pin-dot[filled]").length ?? 0,
    hiddenField: lock ? (() => { const input = lock.querySelector(".lima-lock-pin"); return input?.type === "password" && getComputedStyle(input).opacity === "0"; })() : null,
    label: lock?.querySelector(".lima-lock-pin")?.getAttribute("aria-label") ?? null,
    buttons: lock ? [...lock.querySelectorAll("button")].filter(button => !button.hidden).map(button => button.textContent) : [],
    disabled: lock?.querySelector(".lima-lock-pin")?.disabled ?? null,
  };
};
// Real key presses into the focused field: no Return, no button.
function typeDigits(digits) {
  for (const digit of digits) {
    const event = new KeyboardEvent("", { key: digit, code: `Digit${digit}`, keyCode: 48 + Number(digit) });
    tip.keydown(event);
    tip.keyup(event);
  }
}
async function enterPIN(pin) {
  const lock = document.getElementById("lima-lock");
  const input = lock.querySelector(".lima-lock-pin");
  lock.querySelector(".lima-lock-message").textContent = "";
  input.focus();
  typeDigits(pin);
  await until(() => !document.getElementById("lima-lock") || lock.querySelector(".lima-lock-message").textContent, 8000);
}
"""

FIRST = COMMON + r"""
(async () => {
  await until(() => window.limaAttached, 30000);
  const result = {};
  result.unlockedAtStart = !document.getElementById("lima-lock");
  // Only 4 digits: the runtime refuses anything else, whatever the page sends.
  result.refused = {};
  for (const pin of ["246", "24680", "246802", "24a8"]) {
    result.refused[pin] = await LimaAppLock.manage(window, "setPIN", { pin }).then(() => "accepted", error => String(error?.message ?? error));
  }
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
  // Two digits in: two filled dots, and VoiceOver hears the count.
  document.querySelector("#lima-lock .lima-lock-pin").focus();
  typeDigits("11");
  await wait(100);
  result.partial = lockState();
  // Backspace takes one off.
  const back = new KeyboardEvent("", { key: "Backspace", code: "Backspace", keyCode: 8 });
  tip.keydown(back); tip.keyup(back);
  await wait(100);
  result.afterBackspace = lockState().filled;
  typeDigits("111");
  await until(() => document.getElementById("lima-lock").querySelector(".lima-lock-message").textContent, 8000);
  result.wrong = lockState();
  // A paste with anything but digits is refused.
  const input = document.querySelector("#lima-lock .lima-lock-pin");
  const data = new DataTransfer();
  data.setData("text/plain", "24a8");
  input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  await wait(100);
  result.badPaste = { filled: lockState().filled, message: lockState().message };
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
  // Wrong PINs wait: four free tries, then the dots are off for a while.
  LimaAppLock.lockAll();
  await until(() => document.getElementById("lima-lock"));
  await wait(300);
  const messages = [];
  for (let i = 0; i < 5; i++) {
    await until(() => !document.querySelector("#lima-lock .lima-lock-pin")?.disabled, 3000);
    await enterPIN("1357");
    messages.push(lockState().message);
  }
  const waiting = lockState();
  // Lima's unlock card, stood in for by the test runtime (it draws the real
  // card with Touch ID inside it): "Use PIN" keeps the lock and its dots;
  // Touch ID unlocks and ends the wait.
  const dataDir = Services.env.get("LIMA_DATA_DIR");
  const standIn = answer => IOUtils.writeUTF8(PathUtils.join(dataDir, "unlock-card-standin"), answer);
  const asked = async () => JSON.parse(await IOUtils.readUTF8(PathUtils.join(dataDir, "unlock-card-standin.request.json")));
  const lock = () => document.getElementById("lima-lock");
  await standIn("pin");
  lock().querySelector(".lima-lock-mac").click();
  await until(() => !lock()?.hasAttribute("data-asking") && lock()?.getAttribute("mode") === "pin" && !lock()?.querySelector(".lima-lock-pin-instead:not([hidden])"), 8000);
  await wait(200);
  const pinChoice = { locked: !!lock(), mode: lock()?.getAttribute("mode"), request: await asked() };
  await standIn("authenticated");
  lock().querySelector(".lima-lock-mac").click();
  await until(() => !lock(), 8000);
  const status = await LimaBridge.request("security.lock.status");
  const card = { unlocked: !lock(), locked: status.locked, wait: status.wait, method: Services.prefs.getStringPref("lima.lock.method", "") };
  await IOUtils.remove(PathUtils.join(dataDir, "unlock-card-standin"));
  const off = await LimaAppLock.manage(window, "disable", { pin: "2468" });
  return { atLaunch, unlocked, messages, waiting, pinChoice, card, off, pref: Services.prefs.getBoolPref("lima.lock.enabled", true) };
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
                if not all("4 digits" in answer for answer in first["refused"].values()):
                    problems.append(f"only 4-digit PINs can be set: {first['refused']}")
                if not (locked["dots"] == 4 and locked["filled"] == 0 and locked["hiddenField"]
                        and locked["label"] == "PIN, 0 of 4 digits entered" and "Unlock" not in locked["buttons"]):
                    problems.append(f"the lock screen should show four empty dots and no Unlock button: {locked}")
                if not (first["partial"]["filled"] == 2 and first["partial"]["label"] == "PIN, 2 of 4 digits entered"
                        and first["afterBackspace"] == 1):
                    problems.append(f"typing and Backspace: {first['partial']}, {first['afterBackspace']}")
                if first["wrong"]["filled"] != 0:
                    problems.append(f"a wrong PIN should clear the dots: {first['wrong']}")
                if first["badPaste"]["filled"] != 0 or "digits" not in (first["badPaste"]["message"] or ""):
                    problems.append(f"a paste with letters should be refused: {first['badPaste']}")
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
                if not ("Too many wrong PINs" in (restarted["waiting"]["message"] or "") and restarted["waiting"]["disabled"]):
                    problems.append(f"wrong PINs should make you wait: {restarted['messages']}, {restarted['waiting']}")
                choice, card = restarted["pinChoice"], restarted["card"]
                request = choice["request"]
                if not (choice["locked"] and choice["mode"] == "pin" and request.get("purpose") == "unlock" and request.get("allowPIN")
                        and (request.get("frame") or {}).get("width", 0) > 0 and request.get("pid")):
                    problems.append(f"the unlock card's Use PIN should keep the lock and its dots: {choice}")
                if not (card["unlocked"] and card["locked"] is False and card["wait"] == 0 and card["method"] in ("touchid", "password")):
                    problems.append(f"Touch ID in the unlock card should unlock and end the wait: {card}")
                if restarted["unlocked"]["shown"] or restarted["off"].get("enabled") or restarted["pref"]:
                    problems.append(f"unlock after restart or turning off: {restarted}")
            if problems:
                print(json.dumps(result, indent=1))
                raise RuntimeError("\n".join(problems))
            print(json.dumps(result, indent=1))
            print("Lima locked behind four dots, swallowed shortcuts, refused a wrong PIN and a bad paste, unlocked on the 4th digit with no Return, opened locked after a restart, made wrong PINs wait, and unlocked through Lima's unlock card (Use PIN kept the dots).")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
