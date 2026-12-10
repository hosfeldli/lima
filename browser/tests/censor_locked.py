#!/usr/bin/env python3
"""Censor Mode is locked: on at once, off only after you unlock, and saved.

Turns Censor Mode on for the first time and checks the card in the middle of
the window offers a PIN; sets one there by typing 4 digits twice into the
dots (Lima still opens without a PIN). Then tries every way off (⌃⌘H, the
⌘K command, the sidebar menu's handler, the Settings switch) and checks each
one puts the focus in the PIN and leaves Censor Mode on. A wrong PIN is
refused with App Lock's words and the count; the right PIN turns it off (with
a celebration forced through the injectable random source, which never holds
the unlock up) and Lima remembers "pin" (never the PIN). Connected apps have
no tool for it. Finally turns it on, sets `lima.censor.on` to false in
prefs.js while Lima is closed, restarts Lima, and checks it still opens
censored (the runtime's record wins), pages included, with the PIN focused.

Lima's own pages (Notebook, Settings, Today, Automations, Search) are open in
two windows throughout: some from before it went on, one opened while it was
on, and after the restart a set opened while censored. Each unlock (the PIN
before the restart, Lima's unlock card after it) must leave every one of them
unblurred, read from the page's real computed style (round 8, A1: they stayed
blurred).

Last, turns it off through Lima's unlock card, stood in for by the test
runtime: "Use PIN" keeps it on with the PIN focused, Touch ID turns it off.
Real Touch ID inside the card needs a person; `firstCheck` is tested in Node.

    python3 browser/tests/censor_locked.py build/Lima.app [screenshot-folder]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from censor_mode import LIMA_PAGES, LIMA_PAGE_STATES, OPEN_LIMA_PAGES, lima_page_problems
from lima_fixture import Lima

COMMON = r"""
const done = arguments[arguments.length - 1];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (test()) return true;
  return !!test();
}
const { LimaCensor, CENSOR_PREFS } = ChromeUtils.importESModule("resource://lima/LimaCensor.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const sheet = name => document.querySelector(`#lima-censor-shield .${name}`);
const unlockSheet = () => sheet("lima-censor-unlock");
const pinFocused = () => document.activeElement?.classList?.contains("lima-censor-pin") ?? false;
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(window);
// Real key presses into the dots' hidden field: no Return, no button.
function typeDigits(field, digits) {
  field.focus();
  for (const digit of digits) {
    const event = new KeyboardEvent("", { key: digit, code: `Digit${digit}`, keyCode: 48 + Number(digit) });
    tip.keydown(event);
    tip.keyup(event);
  }
}
async function enterPIN(pin) {
  const node = unlockSheet();
  node.querySelector(".lima-censor-message").textContent = "";
  typeDigits(node.querySelector(".lima-censor-pin"), pin);
  await until(() => !unlockSheet() || node.querySelector(".lima-censor-message").textContent);
  await wait(150);
  return { closed: !unlockSheet(), message: node.querySelector(".lima-censor-message")?.textContent ?? "",
    filled: node.querySelectorAll(".lima-pin-dot[filled]").length, buttons: [...node.querySelectorAll(".lima-action-buttons button")].filter(b => !b.closest("[hidden]")).map(b => b.textContent) };
}
"""

# The PIN typed after a click on the card took focus off its field (and with
# nothing focused at all): the digits still go to the PIN.
AWAY = r"""
async function enterPINAway(pin) {
  const node = unlockSheet();
  node.querySelector(".lima-censor-message").textContent = "";
  node.querySelector(".lima-censor-card, .lima-censor-unlock")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  document.activeElement?.blur?.();
  const focusAfterClick = document.activeElement?.localName ?? null;
  for (const digit of pin) {
    const event = new KeyboardEvent("", { key: digit, code: `Digit${digit}`, keyCode: 48 + Number(digit) });
    tip.keydown(event);
    tip.keyup(event);
  }
  await until(() => !unlockSheet() || node.querySelector(".lima-censor-message").textContent);
  await wait(150);
  return { closed: !unlockSheet(), focusAfterClick, message: node.querySelector(".lima-censor-message")?.textContent ?? "" };
}
"""

FIRST = COMMON + r"""
(async () => {
  await until(() => window.limaAttached, 30000);
  for (let i = 0; i < 150 && !(await LimaBridge.request("security.lock.status").catch(() => null)); i++) await wait(100);
  const result = { startsOff: !LimaCensor.on };
  // First time on: it's on at once, and a sheet offers a PIN.
  await LimaCensor.set(true, { win: window });
  await until(() => sheet("lima-censor-setup"));
  result.onAtOnce = LimaCensor.on && Services.prefs.getBoolPref(CENSOR_PREFS.on, false);
  const setup = sheet("lima-censor-setup");
  result.setupText = setup?.textContent ?? null;
  setup.querySelector(".lima-action-buttons .primary").click();
  await wait(200);
  await wait(200);
  const prompt = () => setup.querySelector(".lima-censor-prompt")?.textContent ?? null;
  result.setPIN = { firstPrompt: prompt(), dots: setup.querySelectorAll(".lima-pin-dot").length };
  // Four digits, then the same four again: no Return, no button.
  typeDigits(setup.querySelector(".lima-censor-pin"), "2580");
  await until(() => prompt() === "Enter it again");
  result.setPIN.secondPrompt = prompt();
  result.setPIN.notYetSet = !(await LimaBridge.request("security.lock.status")).pinSet;
  result.setPIN.cleared = setup.querySelectorAll(".lima-pin-dot[filled]").length === 0;
  // Different the second time: start over.
  typeDigits(setup.querySelector(".lima-censor-pin"), "1111");
  await until(() => setup.querySelector(".lima-censor-message")?.textContent);
  await wait(500);
  result.setPIN.mismatch = { message: setup.querySelector(".lima-censor-message").textContent, prompt: prompt() };
  typeDigits(setup.querySelector(".lima-censor-pin"), "2580");
  await until(() => prompt() === "Enter it again");
  typeDigits(setup.querySelector(".lima-censor-pin"), "2580");
  await until(() => !sheet("lima-censor-setup"));
  const status = await LimaBridge.request("security.lock.status");
  result.pin = { pinSet: status.pinSet, opensWithoutPIN: !status.enabled, method: Services.prefs.getStringPref(CENSOR_PREFS.method, "") };
  // Without a PIN each way off would raise macOS's own prompt: stop here.
  if (!status.pinSet) throw new Error("the PIN wasn't set: " + JSON.stringify(result));

  // Every way off asks, and leaves it on until you unlock.
  const ways = {
    shortcut: () => document.getElementById("cmd_limaCensor").doCommand(),
    command: () => ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs").getCommand("censor-mode").run({ win: window }),
    sidebar: () => LimaCensor.set(false, { win: window }),
  };
  result.ways = {};
  for (const [name, run] of Object.entries(ways)) {
    document.activeElement?.blur?.();
    run();
    const asked = await until(() => unlockSheet() && pinFocused());
    result.ways[name] = { asked, stillOn: LimaCensor.on, pinFirst: pinFocused() };
    await wait(300);
    result.ways[name].onAfterCancel = LimaCensor.on;
  }
  // Settings' switch, from the page itself.
  const tab = gBrowser.addTab("about:lima?view=integrations&section=privacy", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.webProgress?.isLoadingDocument === false, 15000);
  await wait(1500);
  // (It answers once you've unlocked, so don't wait for it.)
  window.limaCensorSettings = tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("Lima")
    .receiveMessage({ name: "browser", data: { kind: "censor", payload: { on: false } } });
  await until(() => unlockSheet());
  result.ways.settingsAsked = !!unlockSheet();
  result.ways.settingsStillOn = LimaCensor.on;
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

UNLOCK = COMMON + AWAY + r"""
(async () => {
  const result = {};
  result.wrong = await enterPIN("1111");
  result.wrongStillOn = LimaCensor.on;
  // Force the rare celebration (the smile) for this unlock.
  const { celebrationSource } = ChromeUtils.importESModule("resource://lima/ui/pin-entry.sys.mjs");
  const random = celebrationSource.random;
  const forced = [0, 0.5];
  celebrationSource.random = () => forced.shift() ?? 0.5;
  // Typed with focus off the field (a click on the card or the page): it still unlocks.
  result.right = await enterPINAway("2580");
  celebrationSource.random = random;
  const party = document.querySelector(".lima-pin-party");
  result.celebration = { kind: party?.dataset.kind ?? null, offAlready: !LimaCensor.on, pieces: party?.children.length ?? 0 };
  await wait(700);
  result.celebration.goneIn600 = !document.querySelector(".lima-pin-party");
  await until(() => !LimaCensor.on);
  result.off = !LimaCensor.on && !Services.prefs.getBoolPref(CENSOR_PREFS.on, true);
  result.method = Services.prefs.getStringPref(CENSOR_PREFS.method, "");
  await wait(300);
  result.limaPages = await (async () => {
    const pages = [];
    let index = 0;
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      index++;
      for (const browser of win.gBrowser.browsers) {
        if (!browser.currentURI?.spec.startsWith("about:lima")) continue;
        const state = await browser.browsingContext.currentWindowGlobal.getActor("LimaCensor").sendQuery("state").catch(error => ({ error: String(error) }));
        pages.push({ window: index, url: browser.currentURI.spec, filter: state.filter ?? null, blurred: !!state.blurred, error: state.error });
      }
    }
    return pages;
  })();
  result.settingsAnswer = await window.limaCensorSettings;
  result.prefsHoldNoPIN = !Services.prefs.getChildList("lima.censor.").some(name =>
    Services.prefs.getPrefType(name) === Services.prefs.PREF_STRING && Services.prefs.getStringPref(name, "").includes("2580"));
  // Connected apps can't reach it: no MCP tool mentions it.
  const tools = await LimaBridge.request("capabilities.typed").catch(() => null);
  result.mcpTools = tools ? JSON.stringify(tools).toLowerCase().includes("censor") : "unavailable";
  // On again, for the restart.
  await LimaCensor.set(true, { win: window });
  gBrowser.selectedTab = gBrowser.addTab("data:text/html,<title>Plan for Ana</title><p id=p>Meet at 4:30 in room 12B</p>",
    { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await wait(800);
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

RESTARTED = COMMON + r"""
(async () => {
  await until(() => window.limaAttached, 30000);
  // prefs.js said off; the runtime's record turns it back on as Lima opens.
  await until(() => LimaCensor.on, 20000);
  // The restored session settles before a new tab is opened.
  await wait(2500);
  const result = {
    on: LimaCensor.on,
    root: document.documentElement.getAttribute("lima-censor"),
    shared: Services.cpmm.sharedData.get("lima.censor"),
    shield: !!document.getElementById("lima-censor-shield"),
  };
  const tab = gBrowser.addTab("data:text/html,<title>Plan for Ana</title><p id=p>Meet at 4:30 in room 12B</p>",
    { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.webProgress?.isLoadingDocument === false, 10000);
  await wait(800);
  result.page = await tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LimaCensor").sendQuery("set", { on: true });
  result.prefLocked = Services.prefs.prefIsLocked(CENSOR_PREFS.on) && Services.prefs.getBoolPref(CENSOR_PREFS.on);
  // Without a PIN, turning off would raise macOS's own Touch ID prompt on
  // this Mac: never from a test.
  for (let i = 0; i < 100 && !(await LimaBridge.request("security.lock.status").catch(() => null)); i++) await wait(100);
  result.pinSet = !!(await LimaBridge.request("security.lock.status")).pinSet;
  if (!result.pinSet) return result;
  document.getElementById("cmd_limaCensor").doCommand();
  result.asked = await until(() => unlockSheet() && pinFocused());
  result.pinFirst = pinFocused();
  result.stillOn = LimaCensor.on;
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

SHOT = r"""
const [theme, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", theme);
setTimeout(() => done(document.documentElement.getAttribute("lima-theme")), 500);
"""

# Lima's unlock card, stood in for by the test runtime (the real card has
# Touch ID inside it, which needs a person): "Use PIN" keeps Censor Mode on
# with the PIN focused; Touch ID turns it off.
TIDY = COMMON + r"""
const out = {};
(async () => {
  const dataDir = Services.env.get("LIMA_DATA_DIR");
  const standIn = answer => IOUtils.writeUTF8(PathUtils.join(dataDir, "unlock-card-standin"), answer);
  const requestFile = PathUtils.join(dataDir, "unlock-card-standin.request.json");
  const asked = async () => IOUtils.exists(requestFile).then(found => found ? IOUtils.readUTF8(requestFile).then(JSON.parse) : null);
  const option = () => unlockSheet()?.querySelector(".lima-unlock-alt");
  // The card never opens over another window: Lima's pages were just opened
  // in a second one, so come back to this window first (a real click does).
  window.focus();
  const active = await until(() => Services.focus.activeWindow === window, 10000);
  await standIn("pin");
  option().click();
  await until(() => option() && !option().hasAttribute("data-asking"));
  await wait(200);
  const pinChoice = out.pinChoice = { active, stillOn: LimaCensor.on, pinFocused: pinFocused(), request: await asked() };
  await standIn("authenticated");
  option().click();
  await until(() => !LimaCensor.on);
  const card = out.card = { off: !LimaCensor.on, shield: !!document.getElementById("lima-censor-shield"),
    method: Services.prefs.getStringPref(CENSOR_PREFS.method, "") };
  card.record = (await LimaBridge.request("security.censor.status")).on;
  await IOUtils.remove(PathUtils.join(dataDir, "unlock-card-standin"));
  await LimaBridge.request("security.lock.disable", { pin: "2580" }).catch(() => {});
  return { off: !LimaCensor.on, pinChoice, card };
})().then(done, error => done({ ...out, error: `${error}\n${error.stack}` }));
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-censor-lock-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            opened = lima.run_args(OPEN_LIMA_PAGES, LIMA_PAGES)
            first = lima.run(FIRST)
            pages_on = lima.run(LIMA_PAGE_STATES)
            if shots and "error" not in first:
                for theme in ("light", "dark"):
                    lima.run_args(SHOT, [theme])
                    (Path(shots) / f"censor-unlock-{theme}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                lima.run_args(SHOT, ["system"])
            unlock = lima.run(UNLOCK) if "error" not in first else {"error": "skipped"}
            # (UNLOCK turns it on again at the end, for the restart.)
            pages_unlocked = unlock.get("limaPages", {"error": "skipped"})
            lima.quit()
            # Turn it off behind Lima's back, the way a person could.
            prefs = lima.profile / "prefs.js"
            text = prefs.read_text()
            edited = text.replace('user_pref("lima.censor.on", true);', 'user_pref("lima.censor.on", false);')
            if edited == text:
                edited = text + '\nuser_pref("lima.censor.on", false);\n'
            prefs.write_text(edited)
            lima.start()
            restarted = lima.run(RESTARTED)
            lima.run_args(OPEN_LIMA_PAGES, [url + "&restarted=1" for url in LIMA_PAGES])
            pages_restarted = lima.run(LIMA_PAGE_STATES)
            tidy = lima.run(TIDY) if restarted.get("asked") else {}
            pages_tidy = lima.run(LIMA_PAGE_STATES)
            result = {"first": first, "unlock": unlock, "restarted": restarted, "tidy": tidy,
                      "limaPages": {"opened": opened, "on": pages_on, "unlocked": pages_unlocked, "restarted": pages_restarted, "tidy": pages_tidy}}
            problems = []
            problems += lima_page_problems(pages_on, True, "while it's on")
            problems += lima_page_problems(pages_unlocked, False, "after the PIN unlock")
            problems += lima_page_problems(pages_restarted, True, "after a restart while censored")
            problems += lima_page_problems(pages_tidy, False, "after the unlock card following a restart")
            if any("error" in part for part in (first, unlock, restarted)):
                problems.append("a step failed")
            else:
                if not (first["startsOff"] and first["onAtOnce"] and "PIN" in (first["setupText"] or "")):
                    problems.append(f"turning on, and the first-time sheet: {first}")
                set_pin = first["setPIN"]
                if not (set_pin["firstPrompt"] == "Enter a 4-digit PIN" and set_pin["dots"] == 4 and set_pin["secondPrompt"] == "Enter it again"
                        and set_pin["notYetSet"] and set_pin["cleared"] and "didn't match" in set_pin["mismatch"]["message"]
                        and set_pin["mismatch"]["prompt"] == "Enter a 4-digit PIN"):
                    problems.append(f"setting a PIN is four dots, twice: {set_pin}")
                if first["pin"] != {"pinSet": True, "opensWithoutPIN": True, "method": "pin"}:
                    problems.append(f"the PIN set for Censor Mode: {first['pin']}")
                for name in ("shortcut", "command", "sidebar"):
                    way = first["ways"][name]
                    if not (way["asked"] and way["stillOn"] and way["pinFirst"] and way["onAfterCancel"]):
                        problems.append(f"{name} should ask for the PIN and stay on: {way}")
                if not (first["ways"]["settingsAsked"] and first["ways"]["settingsStillOn"]):
                    problems.append(f"the Settings switch should ask too: {first['ways']}")
                if not (unlock["wrong"]["message"].startswith("Wrong PIN") and unlock["wrongStillOn"] and unlock["wrong"]["filled"] == 0
                        and "Unlock" not in unlock["wrong"]["buttons"]):
                    problems.append(f"a wrong PIN: {unlock['wrong']}")
                if not (unlock["right"]["closed"] and unlock["off"] and unlock["method"] == "pin" and unlock["prefsHoldNoPIN"]
                        and unlock["settingsAnswer"].get("on") is False):
                    problems.append(f"the right PIN: {unlock}")
                if unlock["celebration"] != {"kind": "smile", "offAlready": True, "pieces": 4, "goneIn600": True}:
                    problems.append(f"a forced celebration plays over an unlock that already happened, and is gone in 600 ms: {unlock['celebration']}")
                if unlock["mcpTools"] is True:
                    problems.append("a connected app has a Censor Mode tool")
                if not (restarted["on"] and restarted["root"] == "true" and restarted["shared"] is True and restarted["shield"] and restarted.get("prefLocked")):
                    problems.append(f"Lima should reopen censored: {restarted}")
                if not (restarted["page"] or {}).get("blurred"):
                    problems.append(f"pages should open censored after a restart: {restarted['page']}")
                if not (restarted["asked"] and restarted["pinFirst"] and restarted["stillOn"]):
                    problems.append(f"after a restart, turning off still asks, PIN first: {restarted}")
                choice, card = tidy.get("pinChoice") or {}, tidy.get("card") or {}
                request = choice.get("request") or {}
                if not (choice.get("stillOn") and choice.get("pinFocused") and request.get("purpose") == "censor"
                        and request.get("allowPIN") and (request.get("frame") or {}).get("width", 0) > 0):
                    problems.append(f"the unlock card's Use PIN should keep Censor Mode on with the PIN focused: {choice}")
                if not (card.get("off") and not card.get("shield") and card.get("record") is False and card.get("method") in ("touchid", "password")):
                    problems.append(f"Touch ID in the unlock card should turn Censor Mode off: {card}")
            print(json.dumps(result, indent=1, ensure_ascii=False))
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Censor Mode turned on at once, focused the PIN every way off, refused a wrong PIN, celebrated without waiting, remembered the method, and survived a restart and a prefs.js edit, and turned off through Lima's unlock card (Use PIN kept the PIN focused).")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
