#!/usr/bin/env python3
"""Mini Lima comes to the front with the keyboard on it, in Lima's look.

Opens Mini Lima's quick search and checks its window is the active one, its
page has the focus and the search box inside it is focused, so you can type
straight away. Then opens a site in it (reusing the window) and checks the
page has the focus. Checks the toolbar wears the sidebar's material (the
sidebar grey, 8 px rows, the white address field) and saves screenshots in
light and dark.

    python3 browser/tests/mini_lima.py build/Lima.app [screenshot-folder]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima

OPEN = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  await gZenWorkspaces.promiseInitialized;
  await wait(1500);
  const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
  const mini = await LimaMini.open();
  for (let i = 0; i < 100 && !mini.gBrowserInit?.delayedStartupFinished; i++) await wait(100);
  const browser = () => mini.gBrowser.selectedBrowser;
  for (let i = 0; i < 100 && browser().webProgress?.isLoadingDocument !== false; i++) await wait(100);
  await wait(1200);
  const doc = mini.document;
  const bar = doc.getElementById("lima-mini-bar");
  const style = node => mini.getComputedStyle(node);
  const sidebar = mini.getComputedStyle(doc.documentElement).getPropertyValue("--lima-sidebar").trim();
  return {
    active: Services.focus.activeWindow === mini,
    pageFocused: doc.activeElement === browser(),
    bar: { background: style(bar).backgroundColor, sidebar, radius: style(bar.querySelector(".lima-mini-icon")).borderTopLeftRadius,
      address: style(bar.querySelector(".lima-mini-address")).backgroundColor, addressRadius: style(bar.querySelector(".lima-mini-address")).borderTopLeftRadius },
  };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# In the quick-search page itself: is its box focused?
BOX = r"""
const done = arguments[arguments.length - 1];
setTimeout(() => done({ focused: document.activeElement?.classList?.contains("mini-input") ?? false, hasFocus: document.hasFocus() }), 300);
"""

SITE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
  // The main window in front first (keeping the Quick View, which clicking
  // away would otherwise dismiss): opening a page in Mini Lima brings it back.
  Services.prefs.setStringPref("lima.mini.outsideClick", "keep");
  const all = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed);
  all().find(win => !win.limaMini)?.focus();
  await wait(300);
  const mini = await LimaMini.open("data:text/html,<title>Plan</title><p>Hello</p>");
  await wait(1200);
  const out = { same: all().filter(win => win.limaMini).length === 1, active: Services.focus.activeWindow === mini,
    pageFocused: mini.document.activeElement === mini.gBrowser.selectedBrowser, cue: mini.limaMiniState.lastCue };
  // A second page joins it: its tab gets a brief ring and the note says so.
  await LimaMini.open("data:text/html,<title>Notes</title><p>Second</p>");
  await wait(700);
  const hint = mini.document.getElementById("lima-mini-hint");
  out.joined = { ring: !!mini.document.querySelector('.lima-mini-tab[aria-selected="true"][data-arrived]'), hint: hint.hidden ? "" : hint.textContent };
  // A page that arrived while another app was in front (the Dock bounced):
  // switching to Lima brings Mini Lima forward with its note.
  out.bounce = typeof mini.getAttention === "function";
  mini.limaMiniState.unseen = { joined: false, app: "Slack" };
  hint.hidden = true;
  all().find(win => !win.limaMini)?.focus();
  await wait(900);
  out.unseen = { active: Services.focus.activeWindow === mini, hint: hint.hidden ? "" : hint.textContent, cleared: !mini.limaMiniState.unseen };
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

THEME = r"""
const [value, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", value);
setTimeout(() => done(value), 600);
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-mini-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            send = lima.send
            opened = lima.run(OPEN)
            box = {}
            if "error" not in opened:
                send("Marionette:SetContext", {"value": "content"})
                found = send("WebDriver:GetWindowHandles", {})
                handles = found if isinstance(found, list) else found["value"]
                for handle in handles:
                    try:
                        send("WebDriver:SwitchToWindow", {"handle": handle, "focus": False})
                        url = send("WebDriver:GetCurrentURL", {})
                    except RuntimeError:
                        continue  # a tab Zen keeps unloaded
                    if "view=mini" in (url if isinstance(url, str) else url.get("value", "")):
                        box = lima.send("WebDriver:ExecuteAsyncScript", {"script": BOX, "args": [], "newSandbox": True, "sandbox": "default"})["value"]
                        break
                send("Marionette:SetContext", {"value": "chrome"})
                found = send("WebDriver:GetWindowHandles", {})
                chrome_handles = found if isinstance(found, list) else found["value"]
                is_mini = "arguments[arguments.length - 1](document.documentElement.hasAttribute('lima-mini'));"
                for handle in chrome_handles:
                    send("WebDriver:SwitchToWindow", {"handle": handle, "focus": False})
                    if shots and lima.run(is_mini):
                        for theme in ("light", "dark"):
                            lima.run_args(THEME, theme)
                            (Path(shots) / f"mini-lima-{theme}.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                        lima.run_args(THEME, "system")
                # The rest runs from the main window.
                for handle in chrome_handles:
                    send("WebDriver:SwitchToWindow", {"handle": handle, "focus": False})
                    if not lima.run(is_mini):
                        break
            site = lima.run(SITE) if "error" not in opened else {"error": "skipped"}
            result = {"opened": opened, "box": box, "site": site}
            print(json.dumps(result, indent=1))
            problems = []
            if "error" in opened or not (opened["active"] and opened["pageFocused"]):
                problems.append(f"Mini Lima should open in front with its page focused: {opened}")
            if not box.get("focused"):
                problems.append(f"the quick search box should have the keyboard: {box}")
            if "error" in site or not (site["same"] and site["active"] and site["pageFocused"]):
                problems.append(f"opening a site brings Mini Lima back to the front: {site}")
            if "error" not in site:
                if site.get("cue") != "front":
                    problems.append(f"a page arriving with Lima in front needs nothing more: {site}")
                if not site["joined"]["ring"] or site["joined"]["hint"] != "New page":
                    problems.append(f"a page joining Mini Lima should ring its tab and say so: {site}")
                if not site["bounce"]:
                    problems.append("Mini Lima should be able to bounce the Dock icon (getAttention)")
                if not (site["unseen"]["active"] and site["unseen"]["hint"] == "From Slack" and site["unseen"]["cleared"]):
                    problems.append(f"switching to Lima should bring an unseen Mini Lima forward with its note: {site}")
            bar = opened.get("bar", {})
            if bar.get("radius") != "8px" or bar.get("addressRadius") != "8px" or bar.get("background") in ("", "rgba(0, 0, 0, 0)"):
                problems.append(f"the toolbar should use Lima's tokens: {bar}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Mini Lima opened in front with the keyboard in its search box, came back for a site, and wore Lima's look.")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
