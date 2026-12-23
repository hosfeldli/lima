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

Firefox's and Zen's settings (round 7) are in the same groups: a switch on a
number preference, an inverted one, a menu, a number and a text field each
write the right value, Lima Search finds and reads them, and every way into
Firefox's or Zen's settings (openPreferences, Zen's settings window, an
about:preferences tab) opens Lima's, except the support escape hatch.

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
    // Recent places only: the empty panel's first steps and commands show either way.
    case "recent": { const place = kind => ["tab", "history", "bookmark", "note", "web"].includes(kind);
      return (await p.query("", { settle: 1200, until: kinds => kinds.some(place) })).some(place); }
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

    # Search always lays the theme's light scrim behind it (direction B);
    # the setting darkens it further, so 20% must be darker than 0%.
    def darkness(color):
        numbers = [float(n) for n in re.findall(r"[\d.]+", color.replace("srgb", ""))]
        if len(numbers) < 4:
            return None
        red, green, blue, alpha = numbers[-4:]
        scale = 1 if "color(" in color else 255
        return alpha * (1 - (red + green + blue) / (3 * scale))
    seen_dim = {}
    for value in (20, 0):
        run.set("Background dimming", value)
        color = run.observe("dimming")
        seen_dim[value] = darkness(color)
        run.check(run.pref("lima.search.dimming") == value and seen_dim[value] is not None, f"Background dimming {value}% → {color}")
        run.results[f"dimming {value}"] = color
    run.check(None not in seen_dim.values() and seen_dim[20] > seen_dim[0] + 0.1,
              f"Background dimming 20% darkens more than 0%: {seen_dim}")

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
    run.flip("Tab previews", "browser.tabs.hoverPreview.enabled", on=False, off=True)
    # Drawing long tab lists on demand is a hidden preference: no switch here.
    run.check(not run.content(READY, "Render large tab lists on demand"), "No \"Render large tab lists on demand\" switch in Appearance")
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


def settings_address(run):
    """about:lima?view=settings&section=about is Settings → About Lima; the old address still works."""
    for address in ("about:lima?view=settings&section=about", "about:lima?view=settings&section=sync", "about:lima?view=integrations&section=help"):
        run.lima.send("Marionette:SetContext", {"value": "content"})
        run.lima.send("WebDriver:Navigate", {"url": address})
        time.sleep(2)
        shown = run.content("return { url: location.href, pane: document.querySelector('.settings-pane:not([hidden])')?.getAttribute('aria-label') ?? null };")
        want = "Sync" if address.endswith("sync") else "About Lima"
        run.check(shown["url"].startswith("about:lima?view=integrations&section=") and shown["pane"] == want, f"{address} opens Settings → {want} ({shown})")
    # A new profile never had AI conversations: no export for them.
    run.open("data", "Export Notebook…")
    legacy = run.content("const b = [...document.querySelectorAll('button')].find(n => n.textContent.startsWith('Export AI conversations')); return { shown: !!b && !b.hidden && b.checkVisibility() };")
    run.check(not legacy["shown"], f"Export AI conversations shows only when earlier versions left some ({legacy})")


def organization(run):
    run.open("organization", "Group tabs by meaning")
    run.flip("Group tabs by meaning", "lima.cleanup.similar", on=False, off=True)
    # Clear All keeps typed pages always (one rule with Cleanup): no switch.
    run.check(not run.content(READY, "Keep pages you've typed into"), "No \"Keep pages you've typed into\" switch")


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


ROUTES = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const url = () => gBrowser.selectedBrowser.currentURI.spec;
  const until = async (test, ms = 6000) => { for (let waited = 0; waited < ms; waited += 100) { if (test()) return true; await wait(100); } return false; };
  const out = {};
  // The app menu's and toolbar's Settings… call openPreferences().
  window.openPreferences("panePrivacy");
  await until(() => url().startsWith("about:lima?view=integrations&section=privacy"));
  out.openPreferences = url();
  document.getElementById("menu_preferences")?.doCommand();
  await until(() => url() === "about:lima?view=integrations&section=general" || url() === "about:lima?view=integrations");
  out.menu = url();
  const { ZenSettings } = ChromeUtils.importESModule("resource:///modules/zen/settings/ZenSettings.sys.mjs");
  ZenSettings.open("tabs");
  await until(() => url().includes("section=browsing"));
  await wait(300);
  out.zen = url();
  out.zenWindow = [...Services.wm.getEnumerator("Zen:Settings")].length;
  // A typed or restored about:preferences address.
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const tab = gBrowser.addTab("about:preferences#search", { triggeringPrincipal: principal });
  gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.currentURI.spec.startsWith("about:lima"));
  out.typed = tab.linkedBrowser.currentURI.spec;
  // Support's escape hatch lets Firefox's page through, once.
  const { LimaSettingsRoute } = ChromeUtils.importESModule("resource://lima/LimaSettingsRoute.sys.mjs");
  LimaSettingsRoute.openOriginal(window, "firefox");
  await until(() => url().startsWith("about:preferences"));
  await wait(1500);
  out.escape = url();
  // Lima Search finds a Firefox setting and reads it.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { SETTINGS } = ChromeUtils.importESModule("resource://lima/ui/settings-index.sys.mjs");
  LimaSearchPanel.open(window, "");
  const panel = LimaSearchPanel.panelFor(window);
  out.searchValue = panel.settingValue(SETTINGS.find(setting => setting.id === "spellcheck"));
  const input = document.getElementById("lima-search-input");
  input.value = "check spelling as you type";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(1200);
  out.searchRows = [...document.querySelectorAll("#lima-search-results [role=option]")].map(row => `${row.dataset.kind}:${row.textContent.slice(0, 40)}`).slice(0, 4);
  panel.close({ restoreFocus: false });
  done(out);
})().catch(error => done({ error: String(error) }));
"""


def browser_settings(run):
    """Firefox's and Zen's settings, in Lima's Settings."""
    run.open("general", "Reopen Windows and Tabs")
    for value, pref in ((False, 1), (True, 3)):
        run.set("Reopen Windows and Tabs", value)
        run.check(run.pref("browser.startup.page") == pref, f"Reopen Windows and Tabs {value} → browser.startup.page = {pref}")
    for value, pref in ((False, 0), (True, 1)):
        run.set("Check Spelling as You Type", value)
        run.check(run.pref("layout.spellcheckDefault") == pref, f"Check Spelling as You Type {value} → layout.spellcheckDefault = {pref}")
    run.set("Website Languages", "fr, en-US, en")
    run.check(run.pref("intl.accept_languages") == "fr, en-US, en", "Website Languages → intl.accept_languages")
    run.set("Website Languages", "en-US, en")
    run.open("browsing", "Switch to Tabs You Open from Links")
    for value in (True, False):
        run.set("Switch to Tabs You Open from Links", value)
        run.check(run.pref("browser.tabs.loadInBackground") is (not value), f"Switch to Tabs You Open from Links {value} → loadInBackground {not value}")
    run.set("Content Process Limit", 4)
    run.check(run.pref("dom.ipc.processCount") == 4, "Content Process Limit → 4")
    run.set("Content Process Limit", 8)
    engines = run.content('return document.querySelector(\'[aria-label="Search Engine"]\')?.options.length ?? 0;')
    run.check(engines > 0, f"Search Engine lists the installed engines ({engines})")
    run.open("privacy", "Cookies")
    run.set("Cookies", 4)
    run.check(run.pref("network.cookie.cookieBehavior") == 4, "Cookies → block cross-site trackers (4)")
    run.set("Cookies", 5)
    run.check(run.pref("network.cookie.cookieBehavior") == 5, "Cookies → keep each site's cookies to itself (5)")
    run.flip("HTTPS-Only Mode", "dom.security.https_only_mode", on=True, off=False)
    run.set("HTTPS-Only Mode", False)
    routes = run.chrome(ROUTES)
    run.results["routes"] = routes
    run.check(routes["openPreferences"].startswith("about:lima?view=integrations&section=privacy"), f"openPreferences opens Lima's Settings ({routes['openPreferences']})")
    run.check(routes["menu"].startswith("about:lima?view=integrations"), f"Settings… in the app menu opens Lima's Settings ({routes['menu']})")
    run.check("section=browsing" in routes["zen"] and routes["zenWindow"] == 0, f"Zen's settings open Lima's Settings ({routes['zen']}, {routes['zenWindow']} Zen windows)")
    run.check(routes["typed"].startswith("about:lima?view=integrations&section=browsing"), f"about:preferences#search becomes Lima's Browsing ({routes['typed']})")
    run.check(routes["escape"].startswith("about:preferences"), f"Open Firefox Settings still reaches Firefox's page for support ({routes['escape']})")
    run.check(routes["searchValue"] is True and any(row.startswith("setting:") for row in routes["searchRows"]),
              f"Lima Search finds and reads Check Spelling as You Type ({routes['searchValue']}, {routes['searchRows']})")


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
                for section in (search, appearance, shortcuts, privacy, organization, settings_address, notes, browser_settings):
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
