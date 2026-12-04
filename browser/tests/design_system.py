#!/usr/bin/env python3
"""The Design System reference (about:lima?page=design), in a packaged Lima.

It shows every --lima-* token theme.css defines with its live value, every
icon in icons.json, the toast, the seven named motions and the components;
⌘K's "Design System" opens it; and dark mode changes the values it shows.

  python3 browser/tests/design_system.py build/Lima.app [--screenshots build/design-shots]
"""
import base64
import json
from pathlib import Path
import re
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]

READ = r"""
const tokens = [...document.querySelectorAll(".ds-token")].filter(row => row.querySelector("code").textContent.startsWith("--lima-"));
const value = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
return {
  title: document.title,
  sections: [...document.querySelectorAll(".ds-section > h2")].map(node => node.textContent),
  tokens: tokens.map(row => row.querySelector("code").textContent),
  empty: tokens.filter(row => !row.querySelector(".ds-value").textContent || row.querySelector(".ds-value").textContent === "—").map(row => row.querySelector("code").textContent),
  icons: document.querySelectorAll(".ds-icons > li").length,
  drawn: [...document.querySelectorAll(".ds-icons > li svg, .ds-icons > li .icon")].length,
  toasts: document.querySelectorAll(".ds-toast").length,
  undo: getComputedStyle(document.querySelector(".ds-undo")).backgroundColor,
  motions: [...document.querySelectorAll(".ds-table tbody th")].map(node => node.textContent),
  unnamed: [...document.querySelectorAll("button, input, select")].filter(node => !node.textContent.trim() && !node.getAttribute("aria-label")
    && !node.getAttribute("placeholder") && !node.closest("label")).map(node => node.outerHTML.slice(0, 80)),
  bg: value("--lima-bg"),
  overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
};
"""

COMMAND = r"""
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(r => setTimeout(r, 250));
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const command = LimaCommands.list({ isPrivate: false }).find(item => item.id === "design-system");
  if (!command) return { error: "no Design System command" };
  await command.run({ win: window });
  await new Promise(r => setTimeout(r, 1500));
  return { url: gBrowser.currentURI.spec, title: command.title };
})().then(done, error => done({ error: String(error) }));
"""


def screenshot(lima, out, name):
    if out:
        out.mkdir(parents=True, exist_ok=True)
        lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 900})
        for section in ("tokens", "icons", "toast", "motion", "components"):
            lima.send("WebDriver:ExecuteScript", {"script": "document.getElementById(arguments[0]).scrollIntoView({ block: 'start' });", "args": [section]})
            time.sleep(0.3)
            (out / f"design-system-{section}-{name}.png").write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))


def main(app, out=None):
    failures, results = [], {}
    theme = (ROOT / "browser/overlay/lima/ui/theme.css").read_text()
    defined = set(re.findall(r"(--lima-[a-z0-9-]+)\s*:", theme))
    icons = len(json.loads((ROOT / "browser/overlay/lima/ui/icons.json").read_text()))
    with tempfile.TemporaryDirectory(prefix="lima-design-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            results["command"] = run_script(lima.send, "chrome", COMMAND, [])
            if results["command"].get("url") != "about:lima?page=design":
                failures.append(f"⌘K Design System opened {results['command']}")
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?page=design"})
            time.sleep(1.5)
            light = lima.send("WebDriver:ExecuteScript", {"script": READ, "args": []})["value"]
            screenshot(lima, out, "light")
            results["light"] = {key: light[key] for key in ("title", "sections", "icons", "toasts", "motions", "bg")} | {"tokens": len(light["tokens"])}
            if light["sections"] != ["Tokens", f"Icons ({icons})", "Toast", "Motion", "Components"]:
                failures.append(f"sections: {light['sections']}")
            missing = sorted(defined - set(light["tokens"]))
            if missing:
                failures.append(f"tokens theme.css defines that the page doesn't show: {missing}")
            if light["empty"]:
                failures.append(f"tokens without a value: {light['empty']}")
            if light["icons"] != icons or light["drawn"] < icons:
                failures.append(f"{light['icons']} icons shown, {light['drawn']} drawn, of {icons}")
            if light["toasts"] != 4 or light["undo"] in ("", "rgba(0, 0, 0, 0)"):
                failures.append(f"toasts {light['toasts']}, Undo background {light['undo']}")
            if light["motions"] != ["open", "move", "return", "gather", "sweep", "pop in", "sink away"]:
                failures.append(f"motions: {light['motions']}")
            if light["unnamed"]:
                failures.append(f"controls without a name: {light['unnamed']}")
            if light["overflow"]:
                failures.append("the page scrolls sideways")
            # Dark: the same names, other values.
            lima.send("Marionette:SetContext", {"value": "chrome"})
            run_script(lima.send, "chrome", 'const done = arguments[arguments.length - 1]; Services.prefs.setStringPref("lima.theme", "dark"); done(true);', [])
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?page=design"})
            time.sleep(1.5)
            dark = lima.send("WebDriver:ExecuteScript", {"script": READ, "args": []})["value"]
            screenshot(lima, out, "dark")
            results["dark"] = {"bg": dark["bg"], "tokens": len(dark["tokens"])}
            if dark["bg"] == light["bg"]:
                failures.append(f"dark mode shows the light background ({dark['bg']})")
        finally:
            lima.shut_down()
    print(json.dumps(results, indent=2, ensure_ascii=False))
    if failures:
        print("\nFailed:\n" + "\n".join(failures))
        sys.exit(1)
    print(f"design system: {results['light']['tokens']} tokens, {icons} icons, 7 motions, light and dark")


if __name__ == "__main__":
    # --screenshots DIR also saves the whole page in light and dark.
    args = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    shots = Path(sys.argv[sys.argv.index("--screenshots") + 1]) if "--screenshots" in sys.argv else None
    main(Path(args[0] if args else ROOT / "build/Lima.app"), shots)
