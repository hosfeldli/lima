#!/usr/bin/env python3
"""Mini Lima, the redesign (to-do Round 8, B1–B9), headless.

  open    Mini Lima opens in front with the keyboard in its search box, in
          Lima's look (the sidebar grey, 8 px rows).
  B1      a page that arrives with Lima in front needs no cue; one that
          can't be seen bounces the Dock once and posts "Opened in Mini
          Lima"; one on screen over another app is left there; switching to
          Lima brings an unseen one forward. (The real full-screen Space is
          mini_fullscreen.py, with a window server.)
  B2      the source chip ("Slack") and the site's name in the header; the
          full address on click and ⌘L.
  B3      back, forward and reload appear only after navigating; ⌘[ ⌘] are
          there and swipes are on.
  B4      Save (⌘S) offers Read Later, a folder and a note; Read Later and
          Save to Folder work; Keep glows lime; Open in Lima is outlined and
          moves the page into the main window, whose row flashes lime.
  B5      a second page shows the pages row: every page as a pill, the
          one you're on selected, the new one flashing; a click, ⌘1–9,
          ⌃Tab and the arrow keys in the row switch pages, × closes one,
          + adds one.
  B6      the key hints line shows the first few times only.
  B7      Esc puts a page from another app away into Browsing Rewind,
          listed under From other apps with its app.
  B8      Quick or Kept is always shown; typing into the page keeps it, and
          says why.
  B9      Mini Lima opens beside the source app's window at about 760 pt
          and remembers its size per app; the Reader button reads articles.

Saves screenshots in light and dark when given a folder.

    python3 browser/tests/mini_lima.py build/Lima.app [screenshot-folder]
"""
import base64
import html
import http.server
import json
from pathlib import Path
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit

from lima_fixture import Lima


class Page(http.server.BaseHTTPRequestHandler):
    """Loopback pages titled by `t`; /article is long enough for Reader."""
    def do_GET(self):
        query = parse_qs(urlsplit(self.path).query)
        title = query.get("t", ["Page"])[0]
        if self.path.startswith("/article"):
            body = "".join(f"<p>{'Browsers keep pages you read for later, and a reader view shows just the words. ' * 6}</p>" for _ in range(14))
            text = f"<!doctype html><html lang=en><title>{html.escape(title)}</title><body><header>Site</header><article><h1>{html.escape(title)}</h1>{body}</article></body></html>"
        else:
            text = f"<!doctype html><title>{html.escape(title)}</title><h1>{html.escape(title)}</h1><p><a id=next href='/next?t=Next'>Next</a></p><input id=box>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(text.encode())

    def log_message(self, *_):
        pass


OPEN = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  await gZenWorkspaces.promiseInitialized;
  await wait(1500);
  Services.prefs.setIntPref("lima.mini.hintUses", 0);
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
    keys: doc.getElementById("lima-mini-keys").hidden ? "" : doc.getElementById("lima-mini-keys").textContent,
    bar: { background: style(bar).backgroundColor, sidebar, radius: style(bar.querySelector(".lima-mini-icon")).borderTopLeftRadius },
  };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# In the quick-search page itself: is its box focused?
BOX = r"""
const done = arguments[arguments.length - 1];
setTimeout(() => done({ focused: document.activeElement?.classList?.contains("mini-input") ?? false, hasFocus: document.hasFocus() }), 300);
"""

# The redesign, item by item, from the main window.
ITEMS = r"""
const [base, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (test, tries = 80) => { for (let i = 0; i < tries && !test(); i++) await wait(100); return !!test(); };
  const { LimaMini } = ChromeUtils.importESModule("resource://lima/LimaMini.sys.mjs");
  const { LimaSignal } = ChromeUtils.importESModule("resource://lima/LimaSignal.sys.mjs");
  const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
  const { LimaBrowsingRewind } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { fromOtherApps } = ChromeUtils.importESModule("resource://lima/ui/rewind-timeline.sys.mjs");
  const { LimaReading } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
  const all = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win => !win.closed);
  const main = all().find(win => !win.limaMini);
  for (const old of all().filter(win => win.limaMini)) old.close();
  await wait(500);
  Services.prefs.setStringPref("lima.mini.outsideClick", "keep");
  const slack = { name: "Slack", bundleId: "com.tinyspeck.slackmacgap",
    window: { left: 40, top: 60, width: 640, height: 780 }, screen: { left: 0, top: 25, width: 1512, height: 920, layout: "test" } };
  const out = {};
  const ready = async win => { await until(() => win.gBrowserInit?.delayedStartupFinished, 100); await until(() => win.gBrowser.selectedBrowser.webProgress?.isLoadingDocument === false); await wait(600); return win; };
  const cardCount = win => [...win.gBrowser.tabs].filter(tab => !tab.closing && !tab.hasAttribute("zen-empty-tab") && !tab.hidden).length;
  const visible = node => !!node && !node.hidden && node.getClientRects().length > 0 && node.ownerDocument.defaultView.getComputedStyle(node).display !== "none";

  // B9: beside the app's window, about 760 points wide.
  Services.xulStore.removeValue(AppConstants.BROWSER_CHROME_URL, "lima-mini", "size:app:com.tinyspeck.slackmacgap");
  Services.prefs.setIntPref("lima.mini.hintUses", 99);
  let mini = await ready(await LimaMini.open(`${base}/plan?t=Q4%20plan`, { source: slack }));
  const doc = mini.document;
  out.beside = { width: mini.outerWidth, left: mini.screenX, expectedLeft: 40 + 640 + 12, side: mini.limaMiniState.side };
  out.keysAfterFewUses = visible(doc.getElementById("lima-mini-keys"));

  // B2: the source chip and the site's name; the whole address on click and ⌘L.
  const site = doc.querySelector(".lima-mini-site");
  out.header = { source: visible(doc.querySelector(".lima-mini-source")) ? doc.querySelector(".lima-mini-source").textContent : "",
    site: site.textContent, addressHidden: doc.querySelector(".lima-mini-field").hidden };
  doc.querySelector(".lima-mini-shown").click();
  out.header.click = { shown: !doc.querySelector(".lima-mini-field").hidden, value: doc.querySelector(".lima-mini-field").value };
  doc.querySelector(".lima-mini-field").blur();
  mini.gBrowser.selectedBrowser.focus();
  mini.dispatchEvent(new mini.KeyboardEvent("keydown", { code: "KeyL", key: "l", metaKey: true, bubbles: true }));
  out.header.cmdL = !doc.querySelector(".lima-mini-field").hidden && doc.querySelector(".lima-mini-field").value.includes("/plan");
  doc.querySelector(".lima-mini-field").blur();

  // B3: no back/forward/reload until you navigate; then they appear.
  const nav = doc.querySelector(".lima-mini-nav");
  out.nav = { before: visible(nav) };
  mini.gBrowser.selectedBrowser.fixupAndLoadURIString(`${base}/next?t=Next`, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await until(() => mini.gBrowser.canGoBack);
  await wait(400);
  out.nav.after = visible(nav);
  // Firefox's own ⌘[ and ⌘] keys, there in Mini Lima too.
  const keyFor = command => [...doc.querySelectorAll("key")].find(key => key.getAttribute("command") === command && key.getAttribute("key") === (command === "Browser:Back" ? "[" : "]") && /accel/.test(key.getAttribute("modifiers") ?? ""));
  out.nav.keys = { back: keyFor("Browser:Back")?.getAttribute("key") ?? "", forward: keyFor("Browser:Forward")?.getAttribute("key") ?? "" };
  doc.getElementById("Browser:Back")?.doCommand();
  await until(() => mini.gBrowser.currentURI.spec.includes("/plan"));
  out.nav.backWorks = mini.gBrowser.currentURI.spec.includes("/plan");
  out.nav.swipes = Services.prefs.getStringPref("browser.gesture.swipe.left", "") !== "" && typeof mini.gGestureSupport === "object";

  // B8: Quick or Kept, always visible; typing keeps it and says why.
  const quick = doc.querySelector(".lima-mini-mode-quick"), keep = doc.querySelector(".lima-mini-mode-keep");
  out.mode = { visible: visible(doc.querySelector(".lima-mini-mode")), quick: quick.getAttribute("aria-pressed"), keep: keep.getAttribute("aria-pressed") };
  mini.gBrowser.selectedBrowser.dispatchEvent(new mini.KeyboardEvent("keydown", { key: "a", bubbles: true }));
  await wait(100);
  out.mode.typed = { mode: mini.limaMiniState.mode, keep: keep.getAttribute("aria-pressed"), label: keep.textContent, title: keep.title,
    hint: doc.getElementById("lima-mini-hint").textContent };
  // B4: Keep glows a desaturated lime when on.
  out.mode.glow = mini.getComputedStyle(keep).boxShadow;
  keep.click();
  out.mode.backToQuick = mini.limaMiniState.mode === "quick" && quick.getAttribute("aria-pressed") === "true";
  mini.limaMiniState.dirty = false;

  // B9: Reader button in the header, for articles.
  const reader = doc.querySelector('.lima-mini-icon[aria-label="Reader"]');
  out.reader = { present: visible(reader), disabledOnPlainPage: reader.disabled };

  // B5: a second link joins the pages row; every way to switch works.
  await LimaMini.open(`${base}/article?t=Long%20read`, { source: slack, external: true });
  await until(() => mini.gBrowser.tabs.length >= 2);
  await wait(200);
  const row = doc.getElementById("lima-mini-pages");
  const pills = () => [...doc.querySelectorAll(".lima-mini-page")];
  const selectedURL = () => mini.gBrowser.selectedTab.linkedBrowser.currentURI.spec;
  const press = init => mini.dispatchEvent(new mini.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  out.stack = { shown: visible(row), pills: pills().length, reused: all().filter(win => win.limaMini).length === 1,
    selected: pills().map(pill => pill.getAttribute("aria-selected")), titles: pills().map(pill => pill.textContent.trim()),
    flashed: LimaSignal.of(pills().at(-1)) === "flash" || pills().at(-1)?.getAttribute("lima-signal") === "flash",
    roles: pills().every(pill => pill.getAttribute("role") === "tab") && doc.querySelector(".lima-mini-pages-list").getAttribute("role") === "tablist",
    pageBelowRow: doc.getElementById("tabbrowser-tabbox").getBoundingClientRect().top >= row.getBoundingClientRect().bottom - 1 };
  await wait(700);
  await until(() => !reader.disabled, 60);
  out.reader.enabledOnArticle = !reader.disabled;
  // Click a pill.
  pills()[0].click();
  await wait(200);
  out.stack.click = selectedURL().includes("/plan") && pills()[0].getAttribute("aria-selected") === "true";
  // ⌘2, then ⌃Tab wraps round, ⌃⇧Tab back.
  press({ code: "Digit2", key: "2", metaKey: true });
  await wait(150);
  out.stack.cmd2 = selectedURL().includes("/article");
  press({ code: "Tab", key: "Tab", ctrlKey: true });
  await wait(150);
  out.stack.ctrlTab = selectedURL().includes("/plan");
  press({ code: "Tab", key: "Tab", ctrlKey: true, shiftKey: true });
  await wait(150);
  out.stack.ctrlShiftTab = selectedURL().includes("/article");
  // ⇧⌘\ puts the keyboard in the row; the arrows move, Return picks.
  press({ code: "Backslash", key: "\\", metaKey: true, shiftKey: true });
  await wait(100);
  const focused = doc.activeElement;
  out.stack.focusRow = !!focused?.classList?.contains("lima-mini-page") && focused.getAttribute("aria-selected") === "true";
  focused?.dispatchEvent(new mini.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
  await wait(50);
  doc.activeElement?.dispatchEvent(new mini.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await wait(150);
  out.stack.arrows = selectedURL().includes("/plan");
  // + adds a page; its × closes it.
  doc.querySelector(".lima-mini-pages-add").click();
  await until(() => pills().length === 3, 30);
  out.stack.add = pills().length === 3 && pills()[2].getAttribute("aria-selected") === "true";
  pills()[2].querySelector(".lima-mini-page-close").click();
  await until(() => pills().length === 2, 30);
  out.stack.close = pills().length === 2 && cardCount(mini) === 2;
  mini.gBrowser.selectedTab = [...mini.gBrowser.tabs].find(tab => tab.linkedBrowser.currentURI.spec.includes("/article"));
  await wait(300);
  if (!reader.disabled) {
    reader.click();
    await until(() => mini.gBrowser.currentURI.spec.startsWith("about:reader"), 60);
    out.reader.opens = mini.gBrowser.currentURI.spec.startsWith("about:reader");
    reader.click();
    await until(() => !mini.gBrowser.currentURI.spec.startsWith("about:reader"), 60);
  }

  // B7: Esc puts the top page away into Rewind's From other apps (with its app).
  const escapeKey = doc.getElementById("key_stop");
  const topURL = mini.gBrowser.currentURI.spec;
  escapeKey.dispatchEvent(new mini.Event("command"));
  await until(() => cardCount(mini) === 1);
  out.escape = { popped: cardCount(mini) === 1 && !mini.closed, stackGone: !visible(row) };
  await wait(900);
  const timeline = await LimaBrowsingRewind.timeline(main, { limit: 200 });
  const shelf = fromOtherApps(timeline.entries);
  out.escape.rewind = shelf.find(item => item.url === topURL) ?? null;

  // B4: Save (⌘S) offers Read Later, a folder and a note.
  mini.focus();
  mini.dispatchEvent(new mini.KeyboardEvent("keydown", { code: "KeyS", key: "s", metaKey: true, bubbles: true }));
  await until(() => doc.getElementById("lima-mini-save-menu")?.state === "open", 30);
  const menu = doc.getElementById("lima-mini-save-menu");
  out.save = { items: [...(menu?.children ?? [])].map(node => node.getAttribute("label")).filter(Boolean) };
  menu?.hidePopup();
  await wait(200);
  // Save to Folder: the page moves into a folder in the main window.
  const tab = main.gBrowser.addTrustedTab(`${base}/keep?t=Kept%20page`, { inBackground: true });
  const folder = main.gZenFolders.createFolder([tab], { label: "Mini Saves", workspaceId: main.gZenWorkspaces.activeWorkspace });
  await wait(500);
  await LimaMini.open(`${base}/save?t=Save%20me`, { source: slack, external: true });
  await until(() => mini.gBrowser.tabs.length >= 2);
  await wait(800);
  await mini.limaMiniControls.saveToFolder(folder);
  await wait(500);
  const inFolder = [...main.gBrowser.tabs].find(item => item.linkedBrowser?.currentURI?.spec.includes("/save"));
  out.save.folder = { moved: !!inFolder, inFolder: inFolder?.group === folder, cards: cardCount(mini) };
  // Read Later: in your Reading List.
  await LimaMini.open(`${base}/later?t=Read%20me%20later`, { source: slack, external: true });
  await until(() => mini.gBrowser.tabs.length >= 2);
  await wait(800);
  await mini.limaMiniControls.readLater();
  await wait(600);
  out.save.readLater = (await LimaReading.readingList()).some(item => item.url.includes("/later"));

  // B4: Open in Lima, outlined; the page moves, live, and its row flashes lime.
  const handoff = doc.querySelector(".lima-mini-handoff");
  out.handoff = { background: mini.getComputedStyle(handoff).backgroundColor, outline: mini.getComputedStyle(handoff).boxShadow };
  const url = mini.gBrowser.currentURI.spec;
  const moved = await mini.limaMiniControls.moveToMain();
  let flash = null;
  for (let i = 0; i < 30 && !flash; i++) { flash = LimaSignal.of(moved); await wait(50); }
  out.handoff.flash = flash;
  out.handoff.moved = !!moved && main.gBrowser.tabs.includes(moved) && moved.linkedBrowser.currentURI.spec === url;
  out.handoff.flew = LimaMini.lastHandoff ?? null;
  await until(() => mini.closed, 40);
  out.handoff.closed = mini.closed;
  if (moved) main.gBrowser.removeTab(moved);

  // B9: the size you leave it at comes back for that app.
  mini = await ready(await LimaMini.open(`${base}/size?t=Size`, { source: slack }));
  mini.resizeTo(700, 600);
  await wait(900);
  mini.close();
  await wait(300);
  mini = await ready(await LimaMini.open(`${base}/size2?t=Size%20again`, { source: slack }));
  out.remembered = { width: mini.outerWidth, height: mini.outerHeight };

  // B1: the fallback cue when it can't be seen, and nothing when it's on screen.
  LimaMini.testAppActive = false;
  LimaMini.testOnScreen = true;
  await LimaMini.open(`${base}/shown?t=Shown`, { source: slack, external: true });
  await wait(900);
  out.attention = { shown: mini.limaMiniState.lastCue };
  LimaMini.testOnScreen = false;
  mini.limaMiniState.notified = null;
  await LimaMini.open(`${base}/hidden?t=Hidden`, { source: slack, external: true });
  await wait(1400);
  out.attention.hidden = { cue: mini.limaMiniState.lastCue, notified: mini.limaMiniState.notified, bounced: mini.limaMiniState.bounced,
    unseen: mini.limaMiniState.unseen };
  LimaMini.testAppActive = null;
  LimaMini.testOnScreen = null;
  // Switching to Lima brings the unseen one forward with its note.
  const hint = doc.getElementById("lima-mini-hint");
  main.focus();
  await wait(900);
  out.attention.unseen = { active: Services.focus.activeWindow === mini, cleared: !mini.limaMiniState.unseen };
  // And with Lima in front, a page needs nothing more.
  await LimaMini.open(`${base}/front?t=Front`, { source: slack, external: true });
  await wait(900);
  out.attention.front = mini.limaMiniState.lastCue;
  mini.limaMiniState.dirty = false;
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

THEME = r"""
const [value, done] = [arguments[0], arguments[arguments.length - 1]];
Services.prefs.setStringPref("lima.theme", value);
setTimeout(() => done(value), 600);
"""


def main(app, shots=None):
    pages = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
    threading.Thread(target=pages.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{pages.server_address[1]}"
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
                # The rest runs from the main window.
                for handle in chrome_handles:
                    send("WebDriver:SwitchToWindow", {"handle": handle, "focus": False})
                    if not lima.run(is_mini):
                        break
            items = lima.run_args(ITEMS, base) if "error" not in opened else {"error": "skipped"}
            if shots and "error" not in items:
                found = send("WebDriver:GetWindowHandles", {})
                for handle in (found if isinstance(found, list) else found["value"]):
                    send("WebDriver:SwitchToWindow", {"handle": handle, "focus": False})
                    if lima.run(is_mini):
                        for theme in ("light", "dark"):
                            lima.run_args(THEME, theme)
                            (Path(shots) / f"mini-lima-{theme}.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                        lima.run_args(THEME, "system")
                        break
            result = {"opened": opened, "box": box, "items": items}
            print(json.dumps(result, indent=1))
            problems = []
            if "error" in opened or not (opened["active"] and opened["pageFocused"]):
                problems.append(f"Mini Lima should open in front with its page focused: {opened}")
            if not box.get("focused"):
                problems.append(f"the quick search box should have the keyboard: {box}")
            bar = opened.get("bar", {})
            if bar.get("radius") != "8px" or bar.get("background") in ("", "rgba(0, 0, 0, 0)"):
                problems.append(f"the header should use Lima's tokens: {bar}")
            if "error" in items:
                raise RuntimeError("\n".join(problems + [f"the Mini Lima items failed to run: {items['error']}"]))
            i = items
            # B6
            if "Esc" not in opened.get("keys", "") or "⌘S" not in opened.get("keys", "") or i["keysAfterFewUses"]:
                problems.append(f"B6: the key hints line shows the first few times only: {opened.get('keys')!r}, later {i['keysAfterFewUses']}")
            # B9
            if abs(i["beside"]["width"] - 760) > 40 or abs(i["beside"]["left"] - i["beside"]["expectedLeft"]) > 30 or i["beside"]["side"] != "right":
                problems.append(f"B9: Mini Lima should open beside the app's window at about 760 pt: {i['beside']}")
            if abs(i["remembered"]["width"] - 700) > 30:
                problems.append(f"B9: the size you left it at should come back for that app: {i['remembered']}")
            r = i["reader"]
            if not (r["present"] and r["disabledOnPlainPage"] and r.get("enabledOnArticle") and r.get("opens")):
                problems.append(f"B9: the Reader button should read articles: {r}")
            # B2
            h = i["header"]
            if h["source"] != "Slack" or h["site"] != "127.0.0.1" or not h["addressHidden"]:
                problems.append(f"B2: the header shows the source chip and the site's name: {h}")
            if not (h["click"]["shown"] and "/plan" in h["click"]["value"] and h["cmdL"]):
                problems.append(f"B2: the full address on click and ⌘L: {h}")
            # B3
            n = i["nav"]
            if n["before"] or not n["after"] or n["keys"]["back"] != "[" or n["keys"]["forward"] != "]" or not n["backWorks"] or not n["swipes"]:
                problems.append(f"B3: back/forward/reload only after navigating; ⌘[ ⌘] and swipes work: {n}")
            # B8
            m = i["mode"]
            if not (m["visible"] and m["quick"] == "true" and m["keep"] == "false"):
                problems.append(f"B8: Quick should be visible and on to start: {m}")
            if not (m["typed"]["mode"] == "kept" and m["typed"]["keep"] == "true" and m["typed"]["label"] == "Kept" and "typed" in m["typed"]["title"]):
                problems.append(f"B8: typing should keep it, visibly, and say why: {m['typed']}")
            if "none" in m["glow"] or not m["backToQuick"]:
                problems.append(f"B4: Keep should glow when on and switch back to Quick: {m}")
            # B5
            s = i["stack"]
            if not (s["shown"] and s["pills"] == 2 and s["reused"] and s["roles"] and s["pageBelowRow"]
                    and s["selected"] == ["false", "true"] and s["flashed"]):
                problems.append(f"B5: a second page shows the pages row, the new page selected and flashing: {s}")
            switching = {key: s[key] for key in ("click", "cmd2", "ctrlTab", "ctrlShiftTab", "focusRow", "arrows", "add", "close")}
            if not all(switching.values()):
                problems.append(f"B5: every way to switch pages works: {switching}")
            # B7
            e = i["escape"]
            if not (e["popped"] and e["stackGone"] and e["rewind"] and e["rewind"]["app"] == "Slack"):
                problems.append(f"B7: Esc puts the page away into Rewind's From other apps, with its app: {e}")
            # B4
            sv = i["save"]
            if sv["items"][:4] != ["Read Later", "Save to Folder", "Append to Note…", "Save to Notebook"]:
                problems.append(f"B4: ⌘S should offer Read Later, a folder and a note: {sv['items']}")
            if not (sv["folder"]["moved"] and sv["folder"]["inFolder"] and sv["folder"]["cards"] == 1) or not sv["readLater"]:
                problems.append(f"B4: Save to Folder and Read Later should work: {sv}")
            ho = i["handoff"]
            if ho["background"] not in ("rgba(0, 0, 0, 0)", "transparent") or "inset" not in ho["outline"]:
                problems.append(f"B4: Open in Lima should be outlined: {ho}")
            if not (ho["moved"] and ho["flash"] == "flash" and ho["closed"] and ho["flew"]):
                problems.append(f"B4: Open in Lima moves the page and its row flashes lime: {ho}")
            # B1
            a = i["attention"]
            if a["shown"] != "shown":
                problems.append(f"B1: on screen over another app needs nothing more: {a}")
            hid = a["hidden"]
            if hid["cue"] != "bounce" or not hid["notified"] or hid["notified"].get("title") != "Opened in Mini Lima" or not hid["unseen"]:
                problems.append(f"B1: out of sight, it bounces and posts 'Opened in Mini Lima', never silently vanishing: {hid}")
            if not (a["unseen"]["active"] and a["unseen"]["cleared"]):
                problems.append(f"B1: switching to Lima brings an unseen Mini Lima forward: {a['unseen']}")
            if a["front"] != "front":
                problems.append(f"B1: with Lima in front a page needs no cue: {a}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Mini Lima: opens beside its app with its source and site, navigates, saves, keeps, switches pages, hints, puts pages into Rewind, reads, and is never lost.")
        finally:
            pages.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
