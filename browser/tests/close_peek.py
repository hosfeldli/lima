#!/usr/bin/env python3
"""Peek before you leave: closing a tab you had open over half an hour, or
typed into, shows the Undo toast with a small picture and the page's title;
Undo brings it back. A tab just opened, or several closed at once, get none.

  python3 browser/tests/close_peek.py build/Lima.app [screenshot-dir]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import html
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

from lima_fixture import Lima, run_script


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        title = parse_qs(urlsplit(self.path).query).get("t", ["Page"])[0]
        body = (f"<!doctype html><title>{html.escape(title)}</title><body style='margin:0;background:#3a6ea5;color:white;font:32px system-ui'>"
                f"<h1 style='margin:40px'>{html.escape(title)}</h1><input id=note style='margin:40px;font-size:24px'></body>")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *_):
        pass


SCENARIO = r"""
const [ORIGIN, done] = arguments;
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  await gZenWorkspaces.promiseInitialized;
  for (let i = 0; i < 80 && !document.getElementById("lima-dock"); i++) await wait(100);
  const space = gZenWorkspaces.activeWorkspace;
  const open = async (path, title) => {
    const tab = gBrowser.addTrustedTab(`${ORIGIN}/${path}?t=${encodeURIComponent(title)}`);
    tab.setAttribute("zen-workspace-id", space);
    gBrowser.selectedTab = tab;
    for (let i = 0; i < 100 && (tab.hasAttribute("busy") || tab.label !== title); i++) await wait(50);
    // Rewind pictures the page you're on once it has loaded.
    await wait(1800);
    return tab;
  };
  const toast = () => document.querySelector("#lima-toasts > .lima-toast[data-peek]:not([hidden])");
  const result = {};

  // Open for over half an hour.
  const long = await open("long", "Quarterly plan");
  long.limaOpenedAt = Date.now() - 31 * 60_000;
  gBrowser.removeTab(long, { animate: false });
  await wait(600);
  const shown = toast();
  result.long = { title: shown?.querySelector("strong")?.textContent, detail: shown?.querySelector(".lima-toast-copy > span")?.textContent,
    picture: (shown?.querySelector(".lima-toast-preview")?.style.backgroundImage ?? "").startsWith('url("data:image/jpeg'), undo: !!shown?.querySelector(".lima-toast-undo") };
  window.__peekShot = true;
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

UNDO = r"""
const [ORIGIN, done] = arguments;
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const toast = () => document.querySelector("#lima-toasts > .lima-toast[data-peek]:not([hidden])");
  const result = {};
  toast().querySelector(".lima-toast-undo").click();
  await wait(1000);
  result.back = tabURL(gBrowser.selectedTab).startsWith(`${ORIGIN}/long`);
  const space = gZenWorkspaces.activeWorkspace;
  // Opened a moment ago, nothing typed: no peek.
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  const fresh = gBrowser.addTrustedTab(`${ORIGIN}/fresh?t=Fresh`);
  fresh.setAttribute("zen-workspace-id", space);
  await wait(800);
  gBrowser.removeTab(fresh, { animate: false });
  await wait(500);
  result.fresh = !toast();
  // Several at once: no peek either.
  const many = [1, 2].map(n => {
    const tab = gBrowser.addTrustedTab(`${ORIGIN}/many${n}?t=Many`);
    tab.setAttribute("zen-workspace-id", space);
    tab.limaOpenedAt = Date.now() - 60 * 60_000;
    return tab;
  });
  await wait(800);
  gBrowser.removeTabs(many, { animate: false });
  await wait(500);
  result.many = !toast();
  return result;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

TYPED_OPEN = r"""
const [ORIGIN, done] = arguments;
const tab = gBrowser.addTrustedTab(`${ORIGIN}/typed?t=${encodeURIComponent("Draft reply")}`);
tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
gBrowser.selectedTab = tab;
done(true);
"""

TYPED_CLOSE = r"""
const [ORIGIN, done] = arguments;
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  const tab = gBrowser.selectedTab;
  await TabStateFlusher.flush(tab.linkedBrowser);
  gBrowser.removeTab(tab, { animate: false });
  await wait(600);
  const shown = document.querySelector("#lima-toasts > .lima-toast[data-peek]:not([hidden])");
  return { title: shown?.querySelector("strong")?.textContent, detail: shown?.querySelector(".lima-toast-copy > span")?.textContent };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

WIDE = r"""
const [ORIGIN, done] = arguments;
(async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await gZenWorkspaces.promiseInitialized;
  for (const node of document.querySelectorAll("#lima-toasts > .lima-toast")) node.remove();
  const space = gZenWorkspaces.activeWorkspace;
  const sidebar = document.getElementById("navigator-toolbox");
  const edge = () => sidebar.getBoundingClientRect().right;
  // One unbroken word far wider than the sidebar: nowhere to wrap.
  const title = n => `Unbroken${n}` + "x".repeat(260);
  const close = async n => {
    const tab = gBrowser.addTrustedTab(`${ORIGIN}/wide${n}?t=${encodeURIComponent(title(n))}`);
    tab.setAttribute("zen-workspace-id", space);
    gBrowser.selectedTab = tab;
    for (let i = 0; i < 100 && (tab.hasAttribute("busy") || tab.label !== title(n)); i++) await wait(50);
    await wait(1200);
    tab.limaOpenedAt = Date.now() - 45 * 60_000;
    gBrowser.removeTab(tab, { animate: false });
    await wait(700);
  };
  const cards = () => [...document.querySelectorAll("#lima-toasts > .lima-toast:not([hidden])")];
  const measure = () => cards().map(card => {
    const box = card.getBoundingClientRect();
    return { right: Math.round(box.right), width: Math.round(box.width), peek: card.hasAttribute("data-peek") };
  });
  await close(1);
  const one = { edge: Math.round(edge()), cards: measure() };
  await close(2);
  const two = { edge: Math.round(edge()), cards: measure() };
  for (const node of cards()) node.remove();
  return { one, two };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-close-peek-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            long = run_script(send, "chrome", SCENARIO, [origin])
            if shots:
                (Path(shots) / "close-peek.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
            rest = run_script(send, "chrome", UNDO, [origin])
            # Type into a page as you would, then close it.
            send("Marionette:SetContext", {"value": "content"})
            def handles():
                found = send("WebDriver:GetWindowHandles", {})
                return set(found if isinstance(found, list) else found["value"])
            known = handles()
            run_script(send, "chrome", TYPED_OPEN, [origin])
            send("Marionette:SetContext", {"value": "content"})
            # The typed page's own tab, once its field is there (on a busy Mac
            # the tab shows up before its page has loaded).
            field = None
            for _ in range(100):
                for handle in handles() - known:
                    send("WebDriver:SwitchToWindow", {"handle": handle})
                    url = send("WebDriver:GetCurrentURL", {})
                    if "/typed?" not in (url["value"] if isinstance(url, dict) else url):
                        continue
                    try:
                        field = send("WebDriver:FindElement", {"using": "css selector", "value": "#note"})["value"]
                    except RuntimeError:
                        pass
                if field:
                    break
                time.sleep(.1)
            if not field:
                raise RuntimeError("the typed page never loaded")
            send("WebDriver:ElementSendKeys", {"id": next(iter(field.values())), "text": "Half a thought"})
            typed = run_script(send, "chrome", TYPED_CLOSE, [origin])
            wide = run_script(send, "chrome", WIDE, [origin])
            result = {"long": long, "rest": rest, "typed": typed, "wide": wide}
            problems = []
            # A long unbroken title, alone or in the two-card stack, keeps every
            # card inside the sidebar (a pixel of rounding allowed).
            for count, key in ((1, "one"), (2, "two")):
                shown = wide.get(key, {})
                cards = shown.get("cards", [])
                if len(cards) != count or not any(card["peek"] for card in cards) \
                        or any(card["right"] > shown["edge"] + 1 for card in cards):
                    problems.append(f"toasts past the sidebar with {count} card(s): {shown}")
            if long.get("long") != {"title": "Quarterly plan", "detail": "Closed", "picture": True, "undo": True}:
                problems.append(f"long-open tab: {long}")
            if rest != {"back": True, "fresh": True, "many": True}:
                problems.append(f"undo and no-peek cases: {rest}")
            if typed != {"title": "Draft reply", "detail": "Closed, with what you typed"}:
                problems.append(f"typed tab: {typed}")
            if problems:
                raise RuntimeError("\n".join(problems))
            print(json.dumps(result, indent=1))
            print("Closing a long-open or typed-in tab showed its picture and title, Undo brought it back, and long titles stayed inside the sidebar.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
