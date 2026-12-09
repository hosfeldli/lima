#!/usr/bin/env python3
"""Save for offline and focus sessions.

Save for offline: Read Later keeps a readable copy of the page (the article
with its pictures, from what the page already loaded). With the network
off, opening it from the Reading List shows that copy under the viewer bar;
Mark as Read deletes it.

Focus sessions: ⌘K's Focus for 45 Minutes turns compact mode on, blocks
the chosen sites (their Blocked page says when they open again), pauses web
notifications and shows the lime ring in the sidebar; Add 15 Minutes moves
the end, and ending puts everything back. A session that ended while Lima
was closed is tidied away at the next start.

    python3 browser/tests/reading_focus.py build/Lima.app [--screenshots DIR]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import zlib

from lima_fixture import Lima, run_script
from adblock_pages import SETTLED, fresh_tab

ARTICLE_HOST = "www.lima-article.com"
DISTRACTION = "www.lima-distraction.com"


def png(width=40, height=24):
    rows = b"".join(b"\x00" + bytes([200, 120, 40, 255]) * width for _ in range(height))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


ARTICLE = ("<!doctype html><html lang=en><meta charset=utf-8><title>How lime trees grow</title><body>"
           "<nav>Menu Home About</nav><article><h1>How lime trees grow</h1><p class=byline>By Pip</p>"
           + "".join(f"<p>Paragraph {i}: lime trees like sun, warmth and well-drained soil, and they need water often in summer.</p>" for i in range(14))
           + "<figure><img src=/tree.png alt=tree width=40 height=24><figcaption>A small tree</figcaption></figure>"
           + "<p>The last paragraph says that patience matters most.</p></article><footer>Footer links</footer>")


class Pages(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/tree.png"):
            body, kind = png(), "image/png"
        elif (self.headers.get("Host") or "").startswith(DISTRACTION):
            body, kind = b"<!doctype html><title>Distraction</title><p>Endless feed</p>", "text/html"
        else:
            body, kind = ARTICLE.encode(), "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=3600")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


SETUP = """
const [names, done] = arguments;
Services.prefs.setStringPref("network.dns.localDomains", names.join(","));
Services.prefs.setBoolPref("dom.security.https_first", false);
Services.prefs.setBoolPref("dom.security.https_first_schemeless", false);
done(true);
"""

COMMON = """
const sleep = ms => new Promise(r => setTimeout(r, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function waitFor(check, message, tries = 100) { for (let i = 0; i < tries; i++) { const v = await check(); if (v) return v; await sleep(100); } throw new Error(message); }
const { LimaReading } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
const { LimaFocus } = ChromeUtils.importESModule("resource://lima/LimaFocus.sys.mjs");
const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");
"""

READ_LATER = COMMON + """
const [url, done] = arguments;
(async () => {
  const tab = gBrowser.selectedTab;
  assert(tab.linkedBrowser.currentURI.spec === url, `On ${tab.linkedBrowser.currentURI.spec}`);
  await LimaReading.readLater(window, tab);
  const copy = await waitFor(() => LimaReading.offlineCopy(url), "No offline copy was kept");
  const rows = await LimaReading.readingRows("");
  return { title: copy.title, picture: copy.html.includes("data:image/png"), text: copy.html.includes("patience matters most"),
    nav: copy.html.includes("Menu Home About"), listed: rows.list.find(item => item.url === url)?.offline === true };
})().then(done, error => done({ error: String(error) }));
"""

OFFLINE_OPEN = COMMON + """
const [url, done] = arguments;
(async () => {
  Services.io.offline = true;
  const how = await LimaReading.open(window, url);
  const browser = gBrowser.selectedBrowser;
  await waitFor(() => browser.currentURI.spec.startsWith("about:lima?view=offline") && !browser.webProgress.isLoadingDocument, "The saved copy didn't open");
  return { how, spec: browser.currentURI.spec, handle: NavigableManager.getIdForBrowser(browser) };
})().then(done, error => done({ error: String(error) }));
"""

OFFLINE_PAGE = """
const done = arguments[arguments.length - 1];
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let text = "", img = null;
  for (let i = 0; i < 100; i++) {
    const doc = document.querySelector(".doc-frame")?.contentDocument;
    text = doc?.body?.textContent ?? "";
    img = doc?.querySelector("img");
    if (text.includes("patience") && img?.naturalWidth) break;
    await sleep(100);
  }
  return { title: document.querySelector(".doc-name strong")?.textContent, text: text.includes("patience matters most"),
    picture: img?.naturalWidth === 40, actions: [...document.querySelectorAll(".doc-actions button")].map(b => b.textContent.trim()) };
})().then(done);
"""

MARK_READ = COMMON + """
const [url, done] = arguments;
(async () => {
  Services.io.offline = false;
  const item = (await LimaReading.readingList()).find(entry => entry.url === url);
  await LimaReading.markRead(item.guid);
  return { gone: !(await LimaReading.offlineCopy(url)) };
})().then(done, error => done({ error: String(error) }));
"""

FOCUS_START = COMMON + """
const [site, done] = arguments;
(async () => {
  const { getCommand } = ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs");
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  LimaCommands.registerAll([]);
  const command = getCommand("focus-45");
  assert(command, "No Focus for 45 Minutes command");
  Services.prefs.setStringPref("lima.focus.sites", site);
  const compactBefore = !!gZenCompactModeManager.preference;
  await command.run({ win: window, isPrivate: false });
  const ring = await waitFor(() => document.getElementById("lima-focus-ring"), "No focus ring in the sidebar");
  const { notificationsPaused } = ChromeUtils.importESModule("resource://lima/LimaFocus.sys.mjs");
  const dnd = notificationsPaused();
  const state = LimaFocus.state();
  return { compactBefore, compact: !!gZenCompactModeManager.preference, minutes: ring.querySelector(".lima-focus-minutes").textContent,
    label: ring.getAttribute("aria-label"), arc: getComputedStyle(ring.querySelector(".lima-focus-arc")).stroke, dnd, active: state.active,
    length: Math.round((state.until - state.started) / 60000), endAvailable: !!getCommand("focus-end")?.available?.({ win: window }) };
})().then(done, error => done({ error: String(error), stack: error.stack }));
"""

FOCUS_BLOCKED = """
const done = arguments[arguments.length - 1];
(async () => {
  for (let i = 0; i < 100 && !document.querySelector(".blocked-page"); i++) await new Promise(r => setTimeout(r, 100));
  return { heading: document.querySelector(".blocked-page h1")?.textContent.trim(), text: document.querySelector(".blocked-page p")?.textContent,
    buttons: [...document.querySelectorAll(".blocked-page button")].map(b => b.textContent) };
})().then(done);
"""

FOCUS_END = COMMON + """
const [url, done] = arguments;
(async () => {
  const before = LimaFocus.state().until;
  LimaFocus.extend(15);
  const extended = Math.round((LimaFocus.state().until - before) / 60000);
  LimaFocus.end(window);
  const { notificationsPaused } = ChromeUtils.importESModule("resource://lima/LimaFocus.sys.mjs");
  const dnd = notificationsPaused() || Services.prefs.prefHasUserValue("alerts.useSystemBackend");
  gBrowser.selectedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
  await waitFor(() => gBrowser.selectedBrowser.currentURI.spec === url && !gBrowser.selectedBrowser.webProgress.isLoadingDocument, "The site didn't open after focus");
  // A session that ended while Lima was closed is tidied away.
  Services.prefs.setStringPref("lima.focus.started", String(Date.now() - 3600000));
  Services.prefs.setStringPref("lima.focus.until", String(Date.now() - 60000));
  LimaFocus.resume();
  // Compact mode turns off once Zen's animation lets it (LimaFocus setCompact).
  for (let i = 0; i < 60 && gZenCompactModeManager.preference; i++) await new Promise(resolve => setTimeout(resolve, 50));
  return { extended, ring: !!document.getElementById("lima-focus-ring"), compact: !!gZenCompactModeManager.preference, dnd,
    active: LimaFocus.state().active, stale: Services.prefs.prefHasUserValue("lima.focus.until") };
})().then(done, error => done({ error: String(error) }));
"""


def check(condition, message, detail):
    if not condition:
        raise RuntimeError(f"{message}: {json.dumps(detail)[:800]}")


def shoot(lima, directory, name, context):
    send = lima.send
    for theme in ("light", "dark"):
        run_script(send, "chrome", 'const [t, done] = arguments; Services.prefs.setStringPref("lima.theme", t); setTimeout(() => done(true), 500);', [theme])
        send("Marionette:SetContext", {"value": context})
        shot = send("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
        (Path(directory) / f"{name}-{theme}.png").write_bytes(base64.b64decode(shot))
    run_script(send, "chrome", 'const done = arguments[0]; Services.prefs.clearUserPref("lima.theme"); done(true);', [])


def main(app, screenshots=None):
    with tempfile.TemporaryDirectory(prefix="lima-reading-focus-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        with ThreadingHTTPServer(("127.0.0.1", 0), Pages) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            port = server.server_port
            article = f"http://{ARTICLE_HOST}:{port}/2026/lime-trees"
            distraction = f"http://{DISTRACTION}:{port}/feed"
            try:
                lima.start()
                send = lima.send
                check(run_script(send, "chrome", SETUP, [[ARTICLE_HOST, DISTRACTION]]) is True, "setup", None)
                fresh_tab(lima)
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": article})
                check(run_script(send, "chrome", SETTLED, [article]) is True, "The article didn't load", None)
                kept = run_script(send, "chrome", READ_LATER, [article])
                check(kept.get("picture") and kept.get("text") and not kept.get("nav") and kept.get("listed") and kept.get("title") == "How lime trees grow",
                      "Read Later didn't keep a readable copy", kept)
                opened = run_script(send, "chrome", OFFLINE_OPEN, [article])
                check(opened.get("how") == "offline", "Offline, the Reading List didn't open the saved copy", opened)
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:SwitchToWindow", {"handle": opened["handle"]})
                page = run_script(send, "content", OFFLINE_PAGE)
                check(page["text"] and page["picture"] and page["title"] == "How lime trees grow" and "Open Original" in page["actions"],
                      "The saved copy didn't show the article and its picture", page)
                if screenshots:
                    shoot(lima, screenshots, "offline-copy", "content")
                gone = run_script(send, "chrome", MARK_READ, [article])
                check(gone.get("gone"), "Mark as Read kept the saved copy", gone)

                focus = run_script(send, "chrome", FOCUS_START, [DISTRACTION.removeprefix("www.")])
                check(focus.get("active") and focus.get("compact") and focus.get("minutes") == "45" and focus.get("length") == 45
                      and focus.get("endAvailable") and focus.get("dnd") is True, "Focus for 45 Minutes", focus)
                handle = fresh_tab(lima)
                send("Marionette:SetContext", {"value": "content"})
                send("WebDriver:Navigate", {"url": distraction})
                landed = run_script(send, "chrome", """
const done = arguments[arguments.length - 1];
(async () => {
  const browser = gBrowser.selectedBrowser;
  for (let i = 0; i < 100; i++) {
    if (browser.currentURI.spec.startsWith("about:lima?view=blocked") && !browser.webProgress.isLoadingDocument) return browser.currentURI.spec;
    await new Promise(r => setTimeout(r, 100));
  }
  return { error: browser.currentURI.spec };
})().then(done);
""")
                check(isinstance(landed, str) and "&focus=" in landed, "The distracting site wasn't held back", landed)
                send("Marionette:SetContext", {"value": "content"})
                blocked = run_script(send, "content", FOCUS_BLOCKED)
                check(blocked.get("heading") == "You're focusing" and "opens again at" in (blocked.get("text") or "")
                      and "End Focus Session" in blocked.get("buttons", []), "The distracting site wasn't held back", blocked)
                if screenshots:
                    shoot(lima, screenshots, "focus-blocked", "content")
                    # The ring sits in the sidebar, which compact mode tucks away until you point at it.
                    run_script(send, "chrome", "const done = arguments[0]; gZenCompactModeManager.preference = false; setTimeout(() => done(true), 600);", [])
                    shoot(lima, screenshots, "focus-ring", "chrome")
                    run_script(send, "chrome", "const done = arguments[0]; gZenCompactModeManager.preference = true; setTimeout(() => done(true), 300);", [])
                ended = run_script(send, "chrome", FOCUS_END, [distraction])
                check(ended.get("extended") == 15 and not ended.get("ring") and ended.get("compact") == focus["compactBefore"]
                      and ended.get("dnd") is False and not ended.get("active") and not ended.get("stale"), "Ending focus", ended)
                print("Read Later keeps a readable copy with its pictures; offline, the Reading List opens it; Mark as Read deletes it. "
                      f"Focus for 45 Minutes: compact mode, {DISTRACTION} held back, notifications paused, the ring; "
                      "Add 15 Minutes and End put everything back; a stale session is tidied at start.")
            except Exception:
                if (root / "browser.log").exists():
                    sys.stderr.write((root / "browser.log").read_text(errors="replace")[-5000:])
                raise
            finally:
                server.shutdown()
                if getattr(lima, "process", None) is not None:
                    lima.shut_down()


if __name__ == "__main__":
    shots = None
    if "--screenshots" in sys.argv:
        shots = sys.argv[sys.argv.index("--screenshots") + 1]
        Path(shots).mkdir(parents=True, exist_ok=True)
    main(Path(sys.argv[1]).resolve(), shots)
