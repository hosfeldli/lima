#!/usr/bin/env python3
"""Settings' left rail, motion and live previews, and the clearest privacy
screen, in a packaged Lima.

  - The rail: every group has an icon.
  - Switching groups slides and crossfades the pane in, under 220 ms.
  - Advanced opens with a height transition; switches slide (160 ms).
  - A setting that saves shows a small check that fades.
  - A setting reached from Lima Search (&setting=) is scrolled to and
    pulses once in lime.
  - Appearance previews the theme and tab size on a small sidebar.
  - Integrations: a new app's row slides in; a row expands with a height
    transition; filtering activity crossfades.
  - Under Reduce Motion nothing travels: no animations, the pulse is still.
  - Privacy → What Lima has learned: the switch, four promises, habits.

With LIMA_SCREENSHOTS=<folder> it saves Integrations, Appearance and Privacy
in light and dark.

  python3 browser/tests/settings_motion.py build/Lima.app
"""
import base64
import os
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script
from mcp_access import Socket, bridge

ROOT = Path(__file__).resolve().parents[2]
APP = "Motion App"

UNTIL = r"""
const until = async (query, tries = 80) => {
  for (let i = 0; i < tries; i++) {
    const value = query();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return null;
};
const longest = node => Math.max(0, ...node.getAnimations({ subtree: true }).map(animation => Number(animation.effect?.getTiming().duration) || 0));
"""

MOTION = r"""
const done = arguments[arguments.length - 1];
""" + UNTIL + r"""
(async () => {
  const nav = await until(() => document.querySelectorAll(".settings-nav button").length === 10 && [...document.querySelectorAll(".settings-nav button")]);
  if (!nav) return "no rail";
  if (!nav.every(button => button.querySelector("svg.icon"))) return "a group has no icon";
  // Switching groups: the pane slides in and crossfades, under 220 ms.
  nav.find(button => button.dataset.section === "appearance").click();
  const pane = document.querySelector(".settings-pane[aria-label='Appearance']");
  const slide = longest(pane);
  if (!(slide > 0 && slide <= 220)) return `group switch took ${slide} ms`;
  // The preview follows tab size and theme.
  const preview = await until(() => document.querySelector(".appearance-preview"));
  if (!preview) return "no preview";
  const row = () => preview.style.getPropertyValue("--pv-row");
  const before = row();
  [...document.querySelectorAll(".tab-size-presets button")].find(button => button.textContent === "Comfortable").click();
  if (!await until(() => row() !== before)) return "preview didn't follow tab size";
  [...document.querySelectorAll(".tab-size-presets button")].find(button => button.textContent === "Balanced").click();
  const theme = pane.querySelector("select[aria-label='Theme']");
  const original = theme.value;
  theme.value = "dark"; theme.dispatchEvent(new Event("change", { bubbles: true }));
  if (!await until(() => preview.getAttribute("lima-theme") === "dark")) return "preview didn't follow the theme";
  theme.value = "light"; theme.dispatchEvent(new Event("change", { bubbles: true }));
  if (!await until(() => preview.getAttribute("lima-theme") === "light")) return "preview didn't go light";
  theme.value = original; theme.dispatchEvent(new Event("change", { bubbles: true }));
  // Switches slide, under 220 ms.
  const knob = await until(() => [...pane.querySelectorAll(".setting-check > input[type=checkbox]")].find(box => !box.disabled));
  if (!knob) return "no switch to flip";
  const duration = parseFloat(getComputedStyle(knob, "::after").transitionDuration) * 1000;
  if (!(duration > 0 && duration <= 220)) return `switch slides in ${duration} ms`;
  // A change that saves shows a check that fades.
  knob.click();
  const check = await until(() => document.querySelector(".setting-saved"));
  if (!check) return "no saved check";
  if (getComputedStyle(check).animationName !== "setting-saved") return "the check doesn't fade";
  await new Promise(resolve => setTimeout(resolve, 500));
  knob.click();
  // Advanced opens with a height transition.
  const advanced = pane.querySelector(":scope > details");
  advanced.querySelector("summary").click();
  const opening = longest(advanced);
  if (!(opening > 0 && opening <= 220)) return `Advanced opened in ${opening} ms`;
  if (!await until(() => advanced.open)) return "Advanced didn't open";
  return true;
})().then(done, error => done(String(error)));
"""

JUMP = r"""
const done = arguments[arguments.length - 1];
""" + UNTIL + r"""
(async () => {
  const pulsed = await until(() => document.querySelector(".setting-pulse"));
  if (!pulsed) return "nothing pulsed";
  if (!/folder guides/i.test(pulsed.textContent)) return `pulsed ${pulsed.textContent}`;
  const style = getComputedStyle(pulsed);
  return { animation: style.animationName, duration: parseFloat(style.animationDuration) * 1000, tint: style.backgroundColor };
})().then(done, error => done(String(error)));
"""

APPS = r"""
const done = arguments[arguments.length - 1];
const step = arguments[0];
""" + UNTIL + r"""
(async () => {
  if (step === "list") {
    const list = await until(() => document.querySelector(".mcp-apps"));
    await until(() => list.dataset.filled);
    return [...list.querySelectorAll(".mcp-app")].map(row => row.dataset.key);
  }
  if (step === "arrived") {
    // A newly connected app slides into its list.
    const row = await until(() => document.querySelector(`.mcp-app[data-key="${arguments[1]}"]`));
    if (!row) return "no new row";
    // The slide is 160 ms, so it may be over by the time this looks: the row is marked.
    return row.dataset.motion === "enter" ? true : "the new row didn't slide in";
  }
  if (step === "expand") {
    const row = document.querySelector(`.mcp-app[data-key="${arguments[1]}"]`);
    row.querySelector(".mcp-app-main").click();
    const detail = row.querySelector(".mcp-app-detail");
    const opening = longest(detail);
    if (!(opening > 0 && opening <= 220)) return `row opened in ${opening} ms`;
    if (!await until(() => !detail.hidden && detail.querySelector(".mcp-recent li, p"))) return "row didn't open";
    // Filtering activity crossfades.
    const chip = await until(() => [...document.querySelectorAll(".mcp-chip")].find(item => item.textContent === "Read"));
    chip.click();
    const faded = await until(() => document.querySelector(".mcp-days").dataset.motion === "refresh");
    [...document.querySelectorAll(".mcp-chip")].find(item => item.textContent === "Read").click();
    return faded ? true : "filtering didn't crossfade";
  }
  return "unknown step";
})().then(done, error => done(String(error)));
"""

STILL = r"""
const done = arguments[arguments.length - 1];
""" + UNTIL + r"""
(async () => {
  const nav = await until(() => document.querySelectorAll(".settings-nav button").length === 10 && [...document.querySelectorAll(".settings-nav button")]);
  nav.find(button => button.dataset.section === "privacy").click();
  const pane = document.querySelector(".settings-pane[aria-label='Privacy & Security']");
  if (longest(pane)) return "the pane moved under Reduce Motion";
  const advanced = pane.querySelector(":scope > details");
  advanced.querySelector("summary").click();
  if (longest(advanced)) return "Advanced resized under Reduce Motion";
  if (!advanced.open) return "Advanced didn't open";
  // What Lima has learned: the switch, four promises, and the habits list.
  const learning = pane.querySelector(".learning-settings");
  if (!learning) return "no learning screen";
  if (!learning.textContent.includes("Learn from how I organize") || !learning.textContent.includes("What Lima has learned")) return "learning words";
  const promises = [...learning.querySelectorAll(".learning-promises li strong")].map(node => node.textContent);
  if (JSON.stringify(promises) !== JSON.stringify(["Only on this Mac", "Only what you do on purpose", "Your rules win", "Never private windows"])) return `promises ${promises}`;
  if (!await until(() => learning.querySelector(".learning-count")?.textContent)) return "no count";
  return true;
})().then(done, error => done(String(error)));
"""

STILL_PULSE = r"""
const done = arguments[arguments.length - 1];
""" + UNTIL + r"""
(async () => {
  const pulsed = await until(() => document.querySelector(".setting-pulse"));
  if (!pulsed) return "nothing pulsed";
  const style = getComputedStyle(pulsed);
  return { animation: style.animationName, tint: style.backgroundColor };
})().then(done, error => done(String(error)));
"""


SEED = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  Services.prefs.setBoolPref("lima.learning.enabled", true);
  for (let i = 0; i < 50 && !(await LimaBridge.request("learning.snapshot")).enabled; i++) await new Promise(r => setTimeout(r, 100));
  const filed = (url, title, folder, folderName) => LimaBridge.request("learning.record",
    { kind: "filed", tabs: [{ id: url, url, title }], folder, folderName });
  await filed("https://github.com/lima/lima/pull/12", "Calmer Tabs header", "f-dev", "Development");
  await filed("https://github.com/lima/lima/issues/40", "Freeze on another Mac", "f-dev", "Development");
  await filed("https://www.allrecipes.com/recipe/1/", "Lemon pasta", "f-cook", "Cooking");
  await LimaBridge.request("learning.record", { kind: "command", query: "clear", id: "clear-all", title: "Clear All" });
  await LimaBridge.request("learning.record", { kind: "revisit", url: "https://mail.example.com/inbox" });
  const snapshot = await LimaBridge.request("learning.snapshot");
  done(snapshot.totals.associations > 0 && snapshot.recent.length >= 3 || JSON.stringify(snapshot.totals));
})().catch(error => done(String(error)));
"""

LEARNED = r"""
const done = arguments[arguments.length - 1];
""" + UNTIL + r"""
(async () => {
  const learning = await until(() => document.querySelector(".learning-settings .learning-item") && document.querySelector(".learning-settings"));
  if (!learning) return "no habits listed";
  if (!learning.querySelector("#lima-learning-enabled").checked) return "the switch is off";
  const habit = [...learning.querySelectorAll(".learning-habits .learning-item")].find(row => row.textContent.includes("Tabs from github.com go in Development"));
  if (!habit) return `habits ${[...learning.querySelectorAll(".learning-habit")].map(node => node.textContent)}`;
  if (!/From \d+ things? you did · (sure|fairly sure|still learning)/.test(habit.textContent)) return `evidence ${habit.textContent}`;
  if (!habit.querySelector("button")?.textContent.includes("Forget")) return "no Forget";
  const recent = [...learning.querySelectorAll(".learning-recent .learning-item")];
  if (recent.length < 3 || !recent.every(row => row.querySelector("button")?.textContent === "Undo")) return `recent ${recent.length}`;
  if (!/\d+ habits? learned from \d+ things? you did/.test(learning.querySelector(".learning-count").textContent)) return "no count";
  // Undo takes back one action.
  recent[0].querySelector("button").click();
  if (!await until(() => learning.querySelector(".learning-status")?.textContent.startsWith("Undone"))) return "Undo didn't answer";
  return true;
})().then(done, error => done(String(error)));
"""


def chrome(lima, script, args=None):
    lima.send("Marionette:SetContext", {"value": "chrome"})
    return run_script(lima.send, "chrome", "const done = arguments[arguments.length - 1];" + script, args or [])


def content(lima, url, script, args=None):
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:Navigate", {"url": url})
    return run_script(lima.send, "content", script, args or [])


def pref(lima, name, value):
    kind = "Int" if isinstance(value, int) and not isinstance(value, bool) else "Bool" if isinstance(value, bool) else "String"
    chrome(lima, f"Services.prefs.set{kind}Pref(arguments[0], arguments[1]); done(true);", [name, value])


def screenshots(lima, folder):
    folder.mkdir(parents=True, exist_ok=True)
    lima.send("Marionette:SetContext", {"value": "chrome"})
    lima.send("WebDriver:SetWindowRect", {"width": 1280, "height": 900})
    scroll = r"""
      const done = arguments[arguments.length - 1];
      (async () => {
        for (let i = 0; i < 80 && !document.querySelector(arguments[0]); i++) await new Promise(r => setTimeout(r, 100));
        await new Promise(r => setTimeout(r, 700));
        const target = document.querySelector(arguments[0]);
        if (arguments[1]) document.querySelector(".mcp-app .mcp-app-main")?.click();
        await new Promise(r => setTimeout(r, 400));
        target?.scrollIntoView({ block: "start" });
        done(true);
      })();
    """
    for theme in ("light", "dark"):
        pref(lima, "lima.theme", theme)
        for name, url, target, expand in (("integrations", "about:lima?view=integrations&section=integrations", ".mcp-part", True),
                                          ("appearance", "about:lima?view=integrations&section=appearance", ".appearance-preview-card", False),
                                          ("learned", "about:lima?view=integrations&section=privacy", ".learning-settings", False)):
            content(lima, url, scroll, [target, expand])
            shot = lima.send("WebDriver:TakeScreenshot", {"full": False})
            shot = shot.get("value", shot) if isinstance(shot, dict) else shot
            (folder / f"settings-{name}-{theme}.png").write_bytes(base64.b64decode(shot))
            if name == "integrations":
                run_script(lima.send, "content", """
                  const done = arguments[arguments.length - 1];
                  [...document.querySelectorAll("button.link")].find(button => button.textContent === "What apps can do").click();
                  setTimeout(() => done(true), 600);
                """)
                shot = lima.send("WebDriver:TakeScreenshot", {"full": False})
                shot = shot.get("value", shot) if isinstance(shot, dict) else shot
                (folder / f"settings-disclaimer-{theme}.png").write_bytes(base64.b64decode(shot))
    pref(lima, "lima.theme", "system")


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-settings-motion-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        sockets = []
        try:
            lima.start()
            pref(lima, "ui.prefersReducedMotion", 0)
            result = content(lima, "about:lima?view=integrations&section=general", MOTION)
            assert result is True, result
            jump = content(lima, "about:lima?view=integrations&section=appearance&setting=folder-guides", JUMP)
            assert isinstance(jump, dict) and jump["animation"] == "setting-pulse" and 0 < jump["duration"] <= 1000, jump

            # Integrations: rows slide in, expand, and the activity crossfades.
            assert bridge(lima, "mcp.external", {"enabled": True}) is True
            path = str(Path(folder) / "runtime/run/runtime.sock")
            first = Socket(path)
            sockets.append(first)
            assert first.send("host.identify", origin="mcp", client="First App")["ok"]
            first.tool("tabs_list")
            listed = content(lima, "about:lima?view=integrations&section=integrations", APPS, ["list"])
            # Raw sockets can't be verified, so they are listed as unverified apps.
            assert listed == ["unverified-first-app"], listed
            second = Socket(path)
            sockets.append(second)
            assert second.send("host.identify", origin="mcp", client=APP)["ok"]
            second.tool("tabs_list")
            lima.send("Marionette:SetContext", {"value": "content"})
            arrived = run_script(lima.send, "content", APPS, ["arrived", "unverified-motion-app"])
            assert arrived is True, arrived
            expanded = run_script(lima.send, "content", APPS, ["expand", "unverified-motion-app"])
            assert expanded is True, expanded
            # What Lima has learned: habits in words with their evidence, Undo.
            lima.send("Marionette:SetContext", {"value": "chrome"})
            seeded = run_script(lima.send, "chrome", SEED)
            assert seeded is True, seeded
            learned = content(lima, "about:lima?view=integrations&section=privacy", LEARNED)
            assert learned is True, learned
            if os.environ.get("LIMA_SCREENSHOTS"):
                screenshots(lima, Path(os.environ["LIMA_SCREENSHOTS"]))

            # Reduce Motion: nothing travels or resizes; the pulse is a still tint.
            pref(lima, "ui.prefersReducedMotion", 1)
            still = content(lima, "about:lima?view=integrations&section=general", STILL)
            assert still is True, still
            pulse = content(lima, "about:lima?view=integrations&section=appearance&setting=folder-guides", STILL_PULSE)
            assert isinstance(pulse, dict) and pulse["animation"] == "none" and pulse["tint"] not in ("", "rgba(0, 0, 0, 0)"), pulse
            print("Settings: rail icons, group slide, Advanced and row expansion, sliding switches, saved check, jump-and-pulse, "
                  "the Appearance preview, new app rows, activity crossfade, Reduce Motion and What Lima has learned passed.")
        finally:
            for sock in sockets:
                sock.close()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/Lima.app").resolve())
