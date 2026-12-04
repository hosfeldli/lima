#!/usr/bin/env python3
"""Every Settings control changes something, in a packaged Lima.

Each control is flipped in the real Settings page (about:lima, content) and
checked from the browser: the preference or runtime value it writes, and,
for every Universal Search setting, what Search then does:

  Search open tabs           a background tab is (not) a result
  Search bookmarks/history   a visited page is (not) a result
  Search notes               a note is (not) a result
  Search local files         Search does (not) ask Spotlight (files.search)
  Native tool results        12*12 does (not) answer inline
  Recent items               the empty panel lists (no) recent places
  Search suggestions         the engine is (not) asked; "to show" caps them
  Background dimming         the scrim darkens by that much
  Zen's address field        ⌘L opens Lima Search (default), or Zen's address field

and for the rest: theme, tab size, sidebar appearance, tab unloading,
search-page cleanup, Mini Lima, the global shortcuts, clipboard history,
Browsing Rewind pictures and the Notebook's options. Buttons that only open
another page or System Settings aren't flipped here.

  python3 browser/tests/settings_controls.py build/Lima.app
"""
import base64
import http.server
import json
import re
from pathlib import Path
import sys
import tempfile
import threading
import time

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "build" / "settings-controls"


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        title = "Zebra Tab Fixture" if self.path.startswith("/zebra") else "Other page"
        body = f"<!doctype html><title>{title}</title><p>{title}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [base] = arguments;
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(resolve => setTimeout(resolve, 250));
  await gZenStartup.promiseInitialized;
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const tab = gBrowser.addTab(`${base}/zebra-tab`, { triggeringPrincipal: principal, inBackground: true });
  for (let i = 0; i < 100 && tab.linkedBrowser.contentTitle !== "Zebra Tab Fixture"; i++) await new Promise(resolve => setTimeout(resolve, 100));
  await PlacesUtils.history.insert({ url: `${base}/yak-history`, title: "Zebra History Fixture", visits: [{ date: new Date() }] });
  await LimaBridge.request("notes.create", { title: "Zebra Note Fixture", markdown: "A note about a zebra." });
  done(true);
})().catch(error => done(String(error)));
"""

HELPERS = r"""
const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { suggestionParts } = ChromeUtils.importESModule("resource://lima/ui/search-ranking.sys.mjs");
const p = {
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  async until(test, ms = 4000) {
    for (let waited = 0; waited < ms; waited += 100) { if (await test()) return true; await this.wait(100); }
    return false;
  },
  panel() { return LimaSearchPanel.panelFor(window); },
  /** Opens Search, types `text`, waits for sources and returns the rows' kinds. */
  async query(text, { settle = 1600, until = null } = {}) {
    LimaSearchPanel.open(window, "");
    const input = document.getElementById("lima-search-input");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const read = () => [...document.querySelectorAll("#lima-search-results [role=option]")].map(row => row.dataset.kind);
    if (until) await this.until(() => until(read()), settle);
    else await this.wait(settle);
    const kinds = read();
    this.panel().close({ restoreFocus: false });
    return kinds;
  },
  /** Records the runtime methods Search calls while `work` runs. */
  async calls(work) {
    const original = LimaBridge.request;
    const seen = [];
    LimaBridge.request = function (method, ...rest) { seen.push(method); return original.call(this, method, ...rest); };
    try { await work(); } finally { LimaBridge.request = original; }
    return seen;
  },
  /** Stands in for the search engine: eight suggestions, and what was asked. */
  async suggestions(text) {
    LimaSearchPanel.open(window, "");
    const panel = this.panel();
    panel.close({ restoreFocus: false });
    const asked = [];
    panel.webRows = async (query, limit) => {
      asked.push(limit);
      return Array.from({ length: 8 }, (_, i) => ({ key: `sugg:${query} ${i}`, kind: "suggestion", icon: "search", title: `${query} ${i}`,
        parts: suggestionParts(query, `${query} ${i}`), action: "Search", browser: true, run() {} }));
    };
    try {
      const kinds = await this.query(text, { settle: 1200 });
      return { asked: asked.length > 0, limit: asked[0] ?? null, shown: kinds.filter(kind => kind === "suggestion").length };
    } finally { delete panel.webRows; }
  },
};
"""

# What each Search control does, observed from the browser.
OBSERVE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const [name] = arguments;
  switch (name) {
    case "tabs": return (await p.query("zebra tab", { until: kinds => kinds.includes("tab") })).includes("tab");
    case "history": return (await p.query("zebra history", { until: kinds => kinds.includes("history") || kinds.includes("bookmark") }))
      .some(kind => kind === "history" || kind === "bookmark");
    case "notes": return (await p.query("zebra note", { settle: 2500, until: kinds => kinds.includes("note") })).includes("note");
    case "files": return (await p.calls(() => p.query("zebra file", { settle: 600 }))).includes("files.search");
    case "tools": return (await p.query("12*12", { settle: 400 })).includes("tool");
    case "recent": return (await p.query("", { settle: 1200, until: kinds => kinds.length > 0 })).length > 0;
    case "suggest": return await p.suggestions("zebra");
    case "dimming": {
      LimaSearchPanel.open(window, "");
      await p.wait(100);
      const color = getComputedStyle(document.getElementById("lima-search-scrim")).backgroundColor;
      p.panel().close({ restoreFocus: false });
      return color;
    }
    case "address": {
      window.openLocation();
      await p.wait(300);
      const open = p.panel()?.isOpen ?? false;
      if (open) p.panel().close({ restoreFocus: false });
      gBrowser.selectedBrowser.focus();
      return open;
    }
    case "theme": return ChromeUtils.importESModule("resource://lima/LimaAppearance.sys.mjs").LimaAppearance.theme();
    case "tabHeight": return document.documentElement.style.getPropertyValue("--lima-tab-height");
    case "domains": return document.documentElement.hasAttribute("lima-sidebar-domains");
    case "guides": return !document.documentElement.hasAttribute("lima-sidebar-hide-guides");
    case "closeButtons": return document.documentElement.getAttribute("lima-close-buttons");
    case "width": return gNavToolbox.getAttribute("width");
    case "shortcuts": return await LimaBridge.request("shortcuts.status");
    case "clipboard": return await LimaBridge.request("clipboard.settings", {});
    case "notesBeside": return await LimaBridge.request("pages.pref", { key: "notesQuickNoteBeside" });
    case "notesPlace": return await LimaBridge.request("pages.pref", { key: "notesQuickNotePlace" });
    case "notesEditor": return await LimaBridge.request("pages.pref", { key: "notesEditor" });
  }
  throw new Error(`unknown check ${name}`);
})().then(done, error => done({ error: String(error) }));
"""

PREF = r"""
const [name, done] = arguments;
const type = Services.prefs.getPrefType(name);
done(type === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name)
  : type === Services.prefs.PREF_INT ? Services.prefs.getIntPref(name)
  : type === Services.prefs.PREF_STRING ? Services.prefs.getStringPref(name) : null);
"""

# In the Settings page: find a control by its aria-label or its label's text.
UI = r"""
const find = name => document.querySelector(`[aria-label="${CSS.escape(name)}"]:is(input, select, textarea)`)
  ?? [...document.querySelectorAll("label")].find(node => node.textContent.trim().startsWith(name))?.querySelector("input, select, textarea")
  ?? [...document.querySelectorAll("button")].find(node => node.textContent.trim() === name);
"""

SET = UI + r"""
const [name, value] = arguments;
const control = find(name);
if (!control) return { error: `no control "${name}" in ${location.href}` };
window.confirm = () => true;
window.alert = () => {};
if (control.localName === "button") { control.click(); return true; }
if (control.type === "checkbox") control.checked = value;
else control.value = String(value);
control.dispatchEvent(new Event("input", { bubbles: true }));
control.dispatchEvent(new Event("change", { bubbles: true }));
return true;
"""

READY = UI + r"""
const [name] = arguments;
const control = find(name);
return !!control && !control.disabled;
"""


class Run:
    def __init__(self, lima):
        self.lima, self.failures, self.results = lima, [], {}

    def chrome(self, script, *args):
        value = run_script(self.lima.send, "chrome", script, list(args))
        if isinstance(value, dict) and value.get("error"):
            raise RuntimeError(value["error"])
        return value

    def content(self, script, *args):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        return self.lima.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})["value"]

    def open(self, section, first):
        self.lima.send("Marionette:SetContext", {"value": "content"})
        self.lima.send("WebDriver:Navigate", {"url": f"about:lima?view=integrations&section={section}"})
        for _ in range(60):
            if self.content(READY, first):
                time.sleep(0.6)  # the page paints saved values once they arrive
                return
            time.sleep(0.25)
        raise RuntimeError(f"Settings → {section} never showed {first!r}")

    def set(self, name, value):
        result = self.content(SET, name, value)
        if isinstance(result, dict) and result.get("error"):
            raise RuntimeError(result["error"])
        time.sleep(0.5)

    def pref(self, name):
        return self.chrome(PREF, name)

    def observe(self, name):
        return self.chrome(HELPERS + OBSERVE, name)

    def check(self, ok, label):
        if not ok:
            self.failures.append(label)
        print(("ok   " if ok else "FAIL ") + label, flush=True)

    def flip(self, label, pref, check=None, on=True, off=False):
        """Off, then on (or the two values given): the pref follows, and so does `check`."""
        record = {}
        for value in (off, on):
            self.set(label, value)
            seen = self.pref(pref)
            self.check(seen == value, f"{label} → {pref} = {value!r} (was {seen!r})")
            if check:
                observed = self.observe(check)
                record[repr(value)] = observed
        self.results[label] = record
        return record


def search(run):
    run.open("browsing", "Search open tabs")
    behaviour = {
        "Search open tabs": ("lima.search.sources.tabs", "tabs"),
        "Search bookmarks and history": ("lima.search.sources.history", "history"),
        "Search notes and note contents": ("lima.search.sources.notes", "notes"),
        "Show native tool results": ("lima.search.tools", "tools"),
        "Show recent items when Search opens": ("lima.search.recent", "recent"),
    }
    for label, (pref, name) in behaviour.items():
        seen = run.flip(label, pref, name)
        run.check(seen.get("False") is False and seen.get("True") is True, f"{label}: Search follows it ({seen})")
    # Off by default: on, then back off.
    seen = run.flip("Search local files", "lima.search.sources.files", "files", on=False, off=True)
    run.check(seen.get("True") is True and seen.get("False") is False, f"Search local files: Spotlight asked only when on ({seen})")

    seen = run.flip("Show search suggestions", "browser.search.suggest.enabled", "suggest")
    run.check(not seen["False"]["asked"] and seen["True"]["asked"] and seen["True"]["shown"] == 3,
              f"Show search suggestions: the engine is asked only when on, 3 shown ({seen})")
    for count in (5, 0, 3):
        run.set("Search suggestions to show", count)
        run.check(run.pref("lima.search.webSuggestions") == count, f"Search suggestions to show → {count}")
        seen = run.observe("suggest")
        run.check((seen["shown"] == count) if count else not seen["asked"], f"Search suggestions to show {count}: {seen}")
        run.results[f"suggestions {count}"] = seen

    for value in (20, 0):
        run.set("Background dimming", value)
        color = run.observe("dimming")
        alpha = re.findall(r"[\d.]+", color.split("/")[-1] if "/" in color else color.split(",")[-1])
        run.check(run.pref("lima.search.dimming") == value and alpha and abs(float(alpha[-1]) - value / 100) < 0.01,
                  f"Background dimming {value}% → {color}")
        run.results[f"dimming {value}"] = color

    seen = run.flip("Use Zen's address field for ⌘T and ⌘L instead of Lima Search", "lima.search.zenAddressBar", "address", on=True, off=False)
    run.check(seen.get("False") is True and seen.get("True") is False, f"Zen's address field: ⌘L follows it ({seen})")
    run.set("Use Zen's address field for ⌘T and ⌘L instead of Lima Search", False)

    # Restore defaults puts every Universal Search setting back.
    run.set("Search open tabs", False)
    run.set("Search suggestions to show", 6)
    run.set("Restore defaults", True)
    # A cleared preference reads as its default (no stored value).
    run.check(run.pref("lima.search.sources.tabs") in (True, None) and run.pref("lima.search.webSuggestions") in (3, None)
              and run.content(UI + 'return find("Search open tabs").checked && find("Search suggestions to show").value === "3";'),
              "Restore defaults resets Universal Search")

    # Search result pages and YouTube.
    for label, pref in (("Hide AI answers", "lima.search.hideAI"), ("Hide sponsored results", "lima.search.hideAds"),
                        ("Hide YouTube Shorts", "lima.youtube.hideShorts")):
        run.flip(label, pref)
    run.set("Bing", False)
    run.check("bing" not in run.pref("lima.search.cleanEngines").split(","), "Filter results on Bing → off")
    run.set("Bing", True)
    run.check("bing" in run.pref("lima.search.cleanEngines").split(","), "Filter results on Bing → on")

    run.set("Unload tabs you haven't used for", 60)
    run.check(run.pref("lima.tabs.unloadAfterMinutes") == 60, "Unload tabs after 1 hour")
    run.set("Unload tabs you haven't used for", 0)
    run.check(run.pref("lima.tabs.unloadAfterMinutes") == 0, "Unload tabs only when memory is low")
    run.flip("Open links from other apps in Mini Lima", "lima.mini.externalLinks", on=False, off=True)
    run.flip("Reuse the open Mini Lima", "lima.mini.reuseWindow")
    run.flip("⌥-click links from search results and link lists to preview them", "lima.glance.linkLists", on=False, off=True)


def appearance(run):
    run.open("appearance", "Color scheme")
    for value in ("dark", "light", "system"):
        run.set("Color scheme", value)
        theme = run.observe("theme")
        run.check(run.pref("lima.theme") == value, f"Color scheme → {value}")
        run.results[f"theme {value}"] = theme
    run.check(run.results["theme dark"] == "dark" and run.results["theme light"] == "light", "the chrome follows Color scheme")
    for label, height in (("Compact", 22), ("Comfortable", 34), ("Balanced", 28)):
        run.set(label, True)
        css = run.observe("tabHeight")
        run.check(run.pref("lima.tabs.height") == height and css == f"{height}px", f"Tab size {label} → {height} px rows ({css})")
    seen = run.flip("Show tab domains", "lima.sidebar.showDomains", "domains", on=False, off=True)
    run.check(seen == {"True": True, "False": False}, f"Show tab domains reaches the sidebar ({seen})")
    seen = run.flip("Show folder guides", "lima.sidebar.showGuides", "guides")
    run.check(seen == {"False": False, "True": True}, f"Show folder guides reaches the sidebar ({seen})")
    run.flip("Preview tabs on hover", "browser.tabs.hoverPreview.enabled", on=False, off=True)
    run.flip("Render large tab trees on demand", "lima.sidebar.lazyRows")
    for value in ("always", "hover"):
        run.set("Tab close buttons", value)
        run.check(run.observe("closeButtons") == value and run.pref("lima.sidebar.closeButtons") == value, f"Tab close buttons → {value}")
    run.set("Sidebar width", 300)
    run.check(run.observe("width") == "300px", "Sidebar width → 300 px")
    run.flip("Tint the toolbar to match the page", "lima.toolbar.tint")


def shortcuts(run):
    run.open("shortcuts", "Lima Search shortcut")
    for value in ("alt+space", "", "cmd+space"):
        run.set("Lima Search shortcut", value)
        state = run.observe("shortcuts")["search"]
        run.check(state["shortcut"] == value, f"Lima Search shortcut → {value or 'off'} ({state})")
        run.results[f"search shortcut {value or 'off'}"] = state
    for value in ("ctrl+cmd+e", "cmd+shift+2"):
        run.set("Scan Text shortcut", value)
        run.check(run.observe("shortcuts")["extract"]["shortcut"] == value, f"Scan Text shortcut → {value}")
    listed = run.content("""
      const terms = [...document.querySelectorAll(".shortcut-list dt")];
      return Object.fromEntries(terms.map(term => [term.textContent, term.nextElementSibling?.textContent]));
    """)
    run.check(listed.get("Clipboard history, in Lima or any app") == "⌃⌘V" and listed.get("Paste as plain text") == "⇧⌘V"
              and "⌥⌘V" not in listed.values(), f"Shortcuts lists clipboard history on ⌃⌘V ({listed})")


def privacy(run):
    run.open("privacy", "Keep what I copy")
    run.set("Keep what I copy", True)
    run.check(run.observe("clipboard")["enabled"] is True, "Keep what I copy → clipboard history on")
    run.set("Keep clipboard history for", 30)
    run.check(run.observe("clipboard")["retentionDays"] == 30, "Keep clipboard history for 30 days")
    run.set("Pause recording", True)
    run.check(run.observe("clipboard")["paused"] is True, "Pause recording")
    run.set("Keep what I copy", False)
    run.check(run.observe("clipboard")["enabled"] is False, "Keep what I copy off → history off")
    run.set("Space for page pictures", 500)
    run.check(run.pref("lima.rewind.thumbnailBudgetMB") == 500, "Browsing Rewind pictures up to 500 MB")
    run.set("Space for page pictures", 0)
    run.check(run.pref("lima.rewind.thumbnails") is False, "Browsing Rewind pictures off")
    run.set("Space for page pictures", 200)
    run.check(run.pref("lima.rewind.thumbnails") is True, "Browsing Rewind pictures back on")
    run.set("Keep pages for", 90)
    run.check(run.pref("lima.rewind.retentionDays") == 90, "Keep Browsing Rewind for 90 days")
    run.set("Keep pages for", 30)
    run.check(run.pref("lima.rewind.retentionDays") == 30, "Keep Browsing Rewind for 30 days")


def organization(run):
    run.open("organization", "Keep pages you've typed into")
    run.flip("Keep pages you've typed into", "lima.clearAll.keepTyped")
    run.set("Keep pages you've typed into", False)


def notes(run):
    run.open("notes", "Quick Note opens")
    for place in ("tab", "window", "beside"):
        run.set("Quick Note opens", place)
        time.sleep(1.5)  # page prefs save on a short debounce
        run.check(run.observe("notesPlace") == place, f"Quick Note opens → {place}")
    run.set("Quick Note from any app", "ctrl+alt+cmd+n")
    time.sleep(1)
    state = run.observe("shortcuts")
    run.check(state["quickNote"]["shortcut"] == "ctrl+alt+cmd+n", f"Quick Note from any app → ⌃⌥⌘N ({state['quickNote']})")
    run.set("Quick Note from any app", "")
    time.sleep(1)
    run.check(run.observe("shortcuts")["quickNote"]["shortcut"] == "", "Quick Note from any app → off")
    run.set("Use the classic editor", True)
    time.sleep(1.5)
    run.check(run.observe("notesEditor") == "classic", "Use the classic editor → classic")
    run.set("Use the classic editor", False)


def screenshot(run, name):
    SHOTS.mkdir(parents=True, exist_ok=True)
    run.lima.send("Marionette:SetContext", {"value": "chrome"})
    data = run.lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]
    (SHOTS / f"{name}.png").write_bytes(base64.b64decode(data))


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-settings-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            run = Run(lima)
            try:
                lima.start()
                setup = run_script(lima.send, "chrome", SETUP, [base])
                if setup is not True:
                    raise RuntimeError(f"setup: {setup}")
                for section in (search, appearance, shortcuts, privacy, organization, notes):
                    section(run)
                    screenshot(run, section.__name__)
            finally:
                lima.shut_down()
        print(json.dumps(run.results, indent=2, ensure_ascii=False))
        if run.failures:
            print("\n".join(["", "Failed:"] + run.failures))
            sys.exit(1)
        print("settings controls: every control changed what it says")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/Lima.app"))
