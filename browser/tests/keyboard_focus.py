#!/usr/bin/env python3
"""Focus, global shortcuts, ⇧⌘V and Scan Text in a packaged Lima.

- Lima never takes focus from another app on its own: while another app is
  in front (LimaFocusGuard stands in for macOS), window.focus() waits until
  you return, getAttention() never bounces the Dock, a shortcut you pressed
  may bring Lima forward, and pages can't raise windows
  (dom.disable_window_flip is locked on).
- ⌘Space from another app opens Lima Search (Escape goes back there); ⌃⌘V
  opens clipboard history from another app and in Lima itself (its own
  <key>, which no Zen or Firefox key shares), and ⌥⌘V is Zen's split view.
- ⇧⌘V pastes the clipboard as plain text, with Markdown and invisible
  characters gone, into an input, a textarea, an editable region, an editor
  that pastes from the clipboard event, and Lima Search's own field.
- Scan Text on Screen is in ⌘K, the sidebar's More menu and Settings.

  python3 browser/tests/keyboard_focus.py build/Lima.app
"""
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading

from lima_fixture import Lima
from source_smoke import run_script

ROOT = Path(__file__).resolve().parents[2]

PAGE = """<!doctype html><title>Paste Fixture</title>
<input id="line"><textarea id="area"></textarea>
<div id="rich" contenteditable="true"></div>
<div id="docs" contenteditable="true"></div>
<script>
  // An editor like Google Docs: it pastes from the clipboard event itself.
  document.getElementById("docs").addEventListener("paste", event => {
    event.preventDefault();
    window.docsGot = { plain: event.clipboardData.getData("text/plain"), html: event.clipboardData.getData("text/html") };
    event.target.textContent = window.docsGot.plain;
  });
</script>"""


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = PAGE.encode()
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
  for (let i = 0; i < 120 && !window.limaAttached; i++) await new Promise(resolve => setTimeout(resolve, 250));
  await gZenStartup.promiseInitialized;
  done(true);
})().catch(error => done(String(error)));
"""

FOCUS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { LimaFocusGuard } = ChromeUtils.importESModule("resource://lima/LimaFocusGuard.sys.mjs");
  const out = {};
  out.flipLocked = Services.prefs.getBoolPref("dom.disable_window_flip") && Services.prefs.prefIsLocked("dom.disable_window_flip");
  out.guarded = window.focus.name === "limaGuardedFocus";
  try {
    LimaFocusGuard.permit(0);
    LimaFocusGuard.testActive = false; // another app is in front
    let before = LimaFocusGuard.blocked.length;
    window.focus();
    out.heldBack = LimaFocusGuard.blocked.length === before + 1;
    before = LimaFocusGuard.blocked.length;
    window.getAttention();
    out.noDockBounce = LimaFocusGuard.blocked.length === before + 1 && /Dock/.test(LimaFocusGuard.blocked.at(-1));
    // A shortcut you pressed: Lima may come forward.
    LimaFocusGuard.permit(2000);
    before = LimaFocusGuard.blocked.length;
    window.focus();
    out.shortcutAllowed = LimaFocusGuard.blocked.length === before;
    LimaFocusGuard.permit(0);
    // Things Lima shows while you're away wait for you (MCP approval sheets).
    let resolved = false;
    const back = LimaFocusGuard.whenActive().then(() => { resolved = true; });
    await wait(200);
    out.waitsWhileAway = !resolved;
    LimaFocusGuard.testActive = true;
    Services.obs.notifyObservers(null, "lima-focus-guard-active");
    await Promise.race([back, wait(2000)]);
    out.resumesOnReturn = resolved;
    // New windows (and the dialogs Firefox opens) are guarded too.
    const other = OpenBrowserWindow();
    await new Promise(resolve => other.addEventListener("load", resolve, { once: true }));
    await wait(300);
    out.newWindowGuarded = other.focus.name === "limaGuardedFocus" && other.getAttention.name !== "getAttention";
    other.close();
    window.focus();
  } finally {
    LimaFocusGuard.testActive = null;
  }
  done(out);
})().catch(error => done({ error: String(error) }));
"""

SUMMON = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const out = {};
  out.search = LimaSearchPanel.summon(window, { event: "ui.searchOpen", data: { limaFront: false } });
  await wait(200);
  const panel = LimaSearchPanel.panelFor(window);
  out.searchOpen = panel.isOpen && !panel.target && panel.summoned === true;
  panel.close({ restoreFocus: false });
  // ⌃⌘V while Lima is in front (the helper's hotkey): clipboard history, here too.
  out.clipboardInLima = LimaSearchPanel.summon(window, { event: "ui.clipboardOpen", data: { limaFront: true } });
  await wait(200);
  out.clipboardInLimaOpen = panel.isOpen && panel.target === "clipboard" && panel.summoned === false;
  panel.close({ restoreFocus: false });
  // ⌃⌘V as a browser key (the helper isn't running): the same view.
  const norm = node => (node.getAttribute("modifiers") ?? "").split(/[,\s]+/).filter(Boolean)
    .map(name => name === "ctrl" ? "control" : name === "meta" ? "accel" : name).sort().join(",");
  const keys = [...document.querySelectorAll("key")].filter(node => (node.getAttribute("key") ?? "").toUpperCase() === "V");
  out.ctrlCmdV = keys.filter(node => norm(node) === "accel,control").map(node => node.id);
  out.altCmdV = keys.filter(node => norm(node) === "accel,alt" && !node.hasAttribute("disabled")).map(node => node.id);
  document.getElementById("cmd_limaClipboard").doCommand();
  await wait(200);
  out.clipboardKeyOpen = panel.isOpen && panel.target === "clipboard";
  panel.close({ restoreFocus: false });
  out.clipboardElsewhere = LimaSearchPanel.summon(window, { event: "ui.clipboardOpen", data: { limaFront: false } });
  await wait(200);
  out.clipboardOpen = panel.isOpen && panel.target === "clipboard";
  panel.close({ restoreFocus: false });
  // Scan Text: ⌘K, the sidebar's More menu and Settings.
  const { listCommands } = ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs");
  ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs").LimaCommands.list({ win: window, isPrivate: false });
  const commands = listCommands({ isPrivate: false });
  out.scanCommand = commands.some(command => command.id === "scan-text" && command.title === "Scan Text on Screen");
  out.pasteCommand = commands.find(command => command.id === "paste-plain")?.shortcut ?? null;
  out.clipboardShortcut = commands.find(command => command.id === "clipboard")?.shortcut ?? null;
  const { UTILITY_SHORTCUTS } = ChromeUtils.importESModule("resource://lima-ui/sidebar-appearance.sys.mjs");
  out.sidebarScan = UTILITY_SHORTCUTS.scan === "Scan Text";
  const key = document.getElementById("lima-key-paste-plain");
  out.pasteKey = key ? `${key.getAttribute("modifiers")}+${key.getAttribute("key")}` : null;
  done(out);
})().catch(error => done({ error: String(error) }));
"""

COPY = r"""
const [text, done] = arguments;
Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
done(true);
"""

# ⇧⌘V as a real key press from the window, the way macOS delivers it.
PRESS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(window);
  const meta = new KeyboardEvent("", { key: "Meta", code: "MetaLeft" });
  const shift = new KeyboardEvent("", { key: "Shift", code: "ShiftLeft" });
  const v = new KeyboardEvent("", { key: "V", code: "KeyV", keyCode: 86 });
  tip.keydown(meta); tip.keydown(shift); tip.keydown(v); tip.keyup(v); tip.keyup(shift); tip.keyup(meta);
  await new Promise(resolve => setTimeout(resolve, 600));
  done(true);
})().catch(error => done(String(error)));
"""

CHROME_FIELD = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { LimaPastePlain } = ChromeUtils.importESModule("resource://lima/LimaPastePlain.sys.mjs");
  LimaSearchPanel.open(window, "");
  const input = document.getElementById("lima-search-input");
  input.focus();
  const result = await LimaPastePlain.paste(window);
  const value = input.value;
  LimaSearchPanel.panelFor(window).close({ restoreFocus: false });
  done({ result, value });
})().catch(error => done({ error: String(error) }));
"""

DIRTY = "# Packing list\n\n- **Passport** and [tickets](https://example.com/t)​\n- `charger` cable"
# Clicks the music player's DJ, play and volume buttons with real mouse
# events (Spotify itself stands in as a stub) and reports whether each ran
# and whether focus stayed in the page; then presses Enter on the DJ button.
DJ_FOCUS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const calls = [];
  const request = LimaBridge.request;
  LimaBridge.request = (method, params) => {
    calls.push([method, params?.action ?? null]);
    return method === "audio.volume" ? Promise.resolve(0.5) : method === "audio.outputs" ? Promise.resolve([]) : Promise.resolve(null);
  };
  const music = document.getElementById("lima-music");
  const dj = music.querySelector(".lima-music-dj");
  const play = music.querySelector('.lima-music-btn[title="Play / pause"]');
  const volume = music.querySelector('.lima-music-bar > .lima-music-btn[aria-expanded]');
  const browser = gBrowser.selectedBrowser;
  const pageFocused = () => document.activeElement === browser && Services.focus.focusedElement === browser;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const results = {};
  try {
    const show = () => { music.hidden = false; dj.hidden = false; music.dataset.source = "Spotify"; };
    for (const [name, button, action] of [["dj", dj, "dj"], ["play", play, "playpause"], ["volume", volume, "audio.volume"]]) {
      show();
      await wait(250);
      const before = pageFocused();
      const count = calls.length;
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      for (const type of ["mousedown", "mouseup"]) {
        window.synthesizeMouseEvent(type, x, y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: 1 }, { toWindow: true, isDOMEventSynthesized: false });
      }
      await wait(400);
      results[name] = { before, ran: calls.slice(count).some(([method, act]) => act === action || method === action),
        pageFocused: pageFocused(), active: document.activeElement?.className || document.activeElement?.localName };
    }
    // The keyboard: Tab reaches the button and activating it plays the DJ.
    show();
    await wait(150);
    dj.focus();
    const count = calls.length;
    dj.click();
    await wait(300);
    results.keyboard = { ran: calls.slice(count).some(([, act]) => act === "dj") };
    gBrowser.selectedBrowser.focus();
  } finally {
    LimaBridge.request = request;
  }
  return results;
})().then(done, error => done({ error: String(error) }));
"""

CLEAN = "Packing list\n\nPassport and tickets\ncharger cable"
LINE = "Packing list Passport and tickets charger cable"


def content(lima, script, *args):
    lima.send("Marionette:SetContext", {"value": "content"})
    return lima.send("WebDriver:ExecuteScript", {"script": script, "args": list(args)})["value"]


def check(failures, ok, label):
    print(("ok   " if ok else "FAIL ") + label)
    if not ok:
        failures.append(label)


def main(app):
    failures, results = [], {}
    with tempfile.TemporaryDirectory(prefix="lima-keys-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            base = f"http://127.0.0.1:{server.server_address[1]}"
            try:
                lima.start()
                check(failures, run_script(lima.send, "chrome", SETUP) is True, "Lima started")
                focus = run_script(lima.send, "chrome", FOCUS)
                results["focus"] = focus
                for key in ("flipLocked", "guarded", "heldBack", "noDockBounce", "shortcutAllowed", "waitsWhileAway", "resumesOnReturn", "newWindowGuarded"):
                    check(failures, focus.get(key) is True, f"focus: {key}")
                summon = run_script(lima.send, "chrome", SUMMON)
                results["summon"] = summon
                check(failures, summon.get("searchOpen") is True, "⌘Space from another app opens Lima Search")
                check(failures, summon.get("clipboardInLima") == "clipboard" and summon.get("clipboardInLimaOpen") is True, "⌃⌘V in Lima opens clipboard history")
                check(failures, summon.get("ctrlCmdV") == ["lima-key-clipboard"] and summon.get("clipboardKeyOpen") is True, "⌃⌘V is Lima's key alone, and opens clipboard history")
                check(failures, summon.get("altCmdV") == ["zen-split-view-vertical"], "⌥⌘V is Zen's vertical split")
                check(failures, summon.get("clipboardOpen") is True, "⌃⌘V from another app opens clipboard history")
                check(failures, summon.get("scanCommand") is True and summon.get("sidebarScan") is True, "Scan Text on Screen is in ⌘K and the sidebar")
                check(failures, summon.get("pasteKey") == "accel,shift+V" and summon.get("pasteCommand") == "⇧⌘V", "⇧⌘V is Paste as Plain Text")
                check(failures, summon.get("clipboardShortcut") == "⌃⌘V", "⌘K lists clipboard history on ⌃⌘V")

                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:Navigate", {"url": f"{base}/paste"})
                paste = {}
                for field, expected in (("line", LINE), ("area", CLEAN), ("rich", CLEAN), ("docs", CLEAN)):
                    run_script(lima.send, "chrome", COPY, [DIRTY])
                    content(lima, f'const node = document.getElementById("{field}"); node.focus(); return true;')
                    run_script(lima.send, "chrome", PRESS)
                    # The editor-like field shows what its paste event carried.
                    got = content(lima, f'const node = document.getElementById("{field}"); return node.id === "docs" ? window.docsGot?.plain ?? "" : "value" in node && node.localName !== "div" ? node.value : node.innerText;')
                    paste[field] = got
                    check(failures, (got or "").strip() == expected, f"⇧⌘V into {field}: {got!r}")
                docs = content(lima, "return window.docsGot ?? null;")
                paste["docsEvent"] = docs
                check(failures, docs and docs["html"] == "" and docs["plain"] == CLEAN, f"an editor's paste event carries only plain text ({docs})")
                undo = content(lima, 'const node = document.getElementById("area"); node.focus(); document.execCommand("undo"); return node.value;')
                check(failures, undo == "", f"Undo takes the paste back ({undo!r})")
                chrome_field = run_script(lima.send, "chrome", CHROME_FIELD)
                paste["searchField"] = chrome_field
                check(failures, chrome_field.get("value") == LINE, f"⇧⌘V into Lima Search's field: {chrome_field}")
                results["paste"] = paste

                # The DJ button (and the rest of the player) leaves focus in
                # the page you're typing in; the keyboard still reaches it.
                lima.send("Marionette:SetContext", {"value": "content"})
                lima.send("WebDriver:Navigate", {"url": f"{base}/paste"})
                content(lima, 'const node = document.getElementById("line"); node.focus(); node.value = "typing"; return true;')
                dj = run_script(lima.send, "chrome", DJ_FOCUS)
                results["dj"] = dj
                if "error" in dj:
                    check(failures, False, f"DJ focus check ran: {dj}")
                else:
                    for name in ("dj", "play", "volume"):
                        check(failures, dj[name]["ran"] is True, f"clicking the player's {name} button runs it")
                        check(failures, dj[name]["pageFocused"] is True, f"clicking the player's {name} button leaves focus in the page ({dj[name]})")
                    check(failures, dj["keyboard"]["ran"] is True, f"the DJ button still works from the keyboard ({dj['keyboard']})")
                typed = content(lima, 'return [document.activeElement?.id ?? null, document.hasFocus()];')
                check(failures, typed == ["line", True], f"the page's field still has focus after the DJ ({typed})")
            finally:
                lima.shut_down()
    print(json.dumps(results, indent=2, ensure_ascii=False))
    if failures:
        print("\n".join(["", "Failed:"] + failures))
        sys.exit(1)
    print("keyboard and focus: all checks passed")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "build/Lima.app"))
