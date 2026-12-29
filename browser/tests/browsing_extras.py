#!/usr/bin/env python3
"""Browsing additions from the roadmap review, in the packaged browser:

- Website shortcuts: "gh" in the address field opens its site; with the site
  already open, Return switches to that tab; ⌘K's form adds one, with Undo.
- Scroll Together: two pages in a split view scroll by the same distance,
  and stop following each other when it's off.
- Tab previews: an unloaded tab's preview shows the picture Lima kept,
  and the tab stays unloaded.
- Glance from the keyboard: Zen's buttons are named, Esc from the sidebar
  closes a Glance, and ⌘O (Open Glance as Tab) keeps it as a tab.
- Reset Site Settings: a site's permissions and zoom go back to their
  defaults, and Undo restores them.

  python3 browser/tests/browsing_extras.py build/Lima.app [screenshot-dir]
"""
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import html
import json
from pathlib import Path
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit

from lima_fixture import Lima, run_script
from browser_parity import COMMON


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        query = parse_qs(urlsplit(self.path).query)
        title = query.get("t", ["Page"])[0]
        tall = "".join(f"<p style='height:120px;margin:0'>Line {n}</p>" for n in range(80))
        body = (f"<!doctype html><title>{html.escape(title)}</title><body style='margin:0;font:20px system-ui'>"
                f"<h1>{html.escape(title)}</h1>{tall}</body>")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *_):
        pass


SETUP = COMMON + r"""
const [ORIGIN] = arguments;
window.__open = async (path, title, select = true) => {
  const tab = gBrowser.addTrustedTab(`${ORIGIN}/${path}?t=${encodeURIComponent(title)}`);
  tab.setAttribute("zen-workspace-id", gZenWorkspaces.activeWorkspace);
  if (select) gBrowser.selectedTab = tab;
  for (let i = 0; i < 200 && (tab.hasAttribute("busy") || tab.label !== title); i++) await wait(25);
  return tab;
};
run(async () => {
  await ready();
  await gZenWorkspaces.promiseInitialized;
  return true;
});
"""

SHORTCUTS = COMMON + r"""
const [ORIGIN] = arguments;
run(async () => {
  const out = {};
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { shortcutURL } = ChromeUtils.importESModule("resource://lima/ui/site-shortcuts.sys.mjs");
  const siteShortcut = text => shortcutURL(text, Services.prefs.getStringPref("lima.sites.shortcuts", "{}"));
  Services.prefs.setStringPref("lima.sites.shortcuts", JSON.stringify({ gh: `${ORIGIN}/home` }));
  const first = async text => {
    LimaSearchPanel.open(window, text);
    const panel = LimaSearchPanel.panelFor(window);
    await until(() => panel.items[0]?.url === `${ORIGIN}/home`, 5000);
    await wait(300);
    const item = panel.items[0];
    const seen = { url: item?.url, switches: !!item?.switchTo };
    await panel.activate(item);
    return seen;
  };
  // No tab on that site yet: Return opens it.
  out.result = await first("gh");
  await until(() => gBrowser.selectedBrowser.currentURI.spec === `${ORIGIN}/home`, 5000);
  out.opened = gBrowser.selectedBrowser.currentURI.spec;
  const site = gBrowser.selectedTab;
  // Now that it's open, from another tab Return switches to it.
  await window.__open("other", "Other");
  out.switch = await first("GH");
  await until(() => gBrowser.selectedTab === site, 5000);
  out.switched = gBrowser.selectedTab === site;
  // More than one word is an ordinary search.
  out.notWhole = siteShortcut("gh issues");
  // ⌘K's form adds one, and Undo takes it back.
  const command = LimaCommands.get("site-shortcut");
  out.defaults = command.defaults({ win: window, context: { url: "https://www.example.org/a" } });
  const result = await command.run({ win: window }, { word: "ex", address: "example.org" });
  out.notice = result.notice;
  out.added = siteShortcut("ex");
  await result.undo();
  out.undone = siteShortcut("ex");
  return out;
});
"""

SPLIT = COMMON + r"""
run(async () => {
  const { LimaSplitScroll } = ChromeUtils.importESModule("resource://lima/LimaSplitScroll.sys.mjs");
  const left = await window.__open("left", "Left");
  const right = await window.__open("right", "Right", false);
  for (let i = 0; i < 100 && right.hasAttribute("busy"); i++) await wait(25);
  gZenViewSplitter.splitTabs([left, right], "vsep");
  await until(() => gZenViewSplitter.splitViewActive && left.group?.hasAttribute("split-view-group"), 5000);
  const outside = LimaSplitScroll.toggle(gBrowser.tabs.find(tab => !tab.group && !tab.hasAttribute("zen-empty-tab")) ?? null);
  const on = LimaSplitScroll.toggle(left);
  await wait(400);
  return { split: gZenViewSplitter.splitViewActive, on, outside, attr: left.group.hasAttribute("lima-scroll-together"),
    handles: (() => { const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs"); return [left, right].map(tab => NavigableManager.getIdForBrowser(tab.linkedBrowser)); })(),
    menu: (() => {
      const { sidebarActions } = ChromeUtils.importESModule("resource://lima/LimaSidebarActions.sys.mjs");
      const action = sidebarActions("tab").find(item => item.id === "split-scroll");
      return action && action.when(window, left) ? action.label(window, left) : null;
    })() };
});
"""

SPLIT_OFF = COMMON + r"""
run(async () => {
  const { LimaSplitScroll } = ChromeUtils.importESModule("resource://lima/LimaSplitScroll.sys.mjs");
  const left = gBrowser.tabs.find(tab => tab.label === "Left");
  return LimaSplitScroll.toggle(left);
});
"""

PREVIEW = COMMON + r"""
const [ORIGIN] = arguments;
run(async () => {
  const out = {};
  // Leave split view first; previews are about the sidebar.
  gZenViewSplitter.unsplitCurrentView?.();
  await wait(300);
  Services.prefs.setBoolPref("browser.tabs.hoverPreview.enabled", true);
  const tab = await window.__open("sleepy", "Sleepy page", false);
  await window.__open("awake", "Awake page");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  // A picture Rewind kept of that address.
  const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = 320; canvas.height = 200;
  const g = canvas.getContext("2d"); g.fillStyle = "#c0392b"; g.fillRect(0, 0, 320, 200);
  const data = canvas.toDataURL("image/jpeg", 0.8);
  await LimaBridge.request("browsing.thumbnails.put", { url: `${ORIGIN}/sleepy?t=Sleepy%20page`, data, at: Date.now() });
  gBrowser.discardBrowser(tab);
  await until(() => tab.hasAttribute("pending"), 3000);
  out.pendingBefore = tab.hasAttribute("pending");
  const { cachedPicture } = ChromeUtils.importESModule("resource://lima/LimaTabPreview.sys.mjs");
  out.cached = (await cachedPicture(window, tab))?.slice(0, 15) ?? null;
  tab.dispatchEvent(new CustomEvent("TabHoverStart", { bubbles: true }));
  const panel = () => document.getElementById("tab-preview-panel");
  await until(() => panel()?.querySelector(".lima-tab-preview-picture"), 4000);
  await wait(400);
  const picture = panel()?.querySelector(".lima-tab-preview-picture");
  out.panelOpen = panel()?.state ?? null;
  out.picture = picture?.getAttribute("src")?.slice(0, 15) ?? null;
  out.shown = !!picture && !picture.parentElement.classList.contains("hide-thumbnail");
  out.pendingAfter = tab.hasAttribute("pending");
  // A loaded tab is Firefox's own live picture, not ours.
  return out;
});
"""

PREVIEW_END = COMMON + r"""
run(async () => {
  const tab = gBrowser.tabs.find(item => item.label === "Sleepy page");
  tab.dispatchEvent(new CustomEvent("TabHoverEnd", { bubbles: true }));
  gBrowser.tabContainer.previewPanel?.deactivate(null, { force: true });
  Services.prefs.clearUserPref("browser.tabs.hoverPreview.enabled");
  await wait(300);
  return { pending: tab.hasAttribute("pending") };
});
"""

GLANCE = COMMON + r"""
const [ORIGIN] = arguments;
run(async () => {
  const out = {};
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const template = document.getElementById("zen-glance-sidebar-template").content;
  out.labels = [".zen-glance-sidebar-close", ".zen-glance-sidebar-open", ".zen-glance-sidebar-split"]
    .map(selector => template.querySelector(selector)?.getAttribute("aria-label"));
  const base = await window.__open("base", "Base");
  const openGlance = async title => {
    gZenGlanceManager.openGlance({ url: `${ORIGIN}/glance?t=${encodeURIComponent(title)}`, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), x: 100, y: 100, width: 10, height: 10 });
    await until(() => gBrowser.selectedTab.hasAttribute("zen-glance-tab") && !gZenGlanceManager.animatingOpen, 5000);
    await wait(900);
    return gBrowser.selectedTab;
  };
  const glance = await openGlance("Preview one");
  out.opened = glance.hasAttribute("zen-glance-tab");
  out.commandOffered = !!LimaCommands.get("glance-tab")?.available({ win: window });
  // Esc with focus in the sidebar closes it.
  document.getElementById("tabbrowser-tabs").focus?.();
  gBrowser.tabContainer.focus?.();
  document.activeElement?.blur?.();
  window.focus();
  press("Escape");
  await until(() => !gBrowser.tabs.some(tab => tab.hasAttribute("zen-glance-tab")), 5000);
  await wait(600);
  out.escClosed = !gBrowser.tabs.some(tab => tab.hasAttribute("zen-glance-tab"));
  out.backOnBase = gBrowser.selectedTab === base;
  // ⌘K's Open Glance as Tab keeps the page as an ordinary tab.
  const second = await openGlance("Preview two");
  await LimaCommands.get("glance-tab").run({ win: window });
  await until(() => !second.hasAttribute("zen-glance-tab"), 5000);
  await wait(800);
  out.promoted = second.isConnected && !second.hasAttribute("zen-glance-tab") && second.label === "Preview two";
  out.notOffered = !LimaCommands.get("glance-tab").available({ win: window });
  return out;
});
"""

RESET = COMMON + r"""
const [ORIGIN] = arguments;
run(async () => {
  const out = {};
  const { SitePermissions } = ChromeUtils.importESModule("resource:///modules/SitePermissions.sys.mjs");
  const { LimaSiteSettings } = ChromeUtils.importESModule("resource://lima/LimaSiteSettings.sys.mjs");
  const tab = await window.__open("settings-page", "Site settings");
  const principal = Services.scriptSecurityManager.createContentPrincipalFromOrigin(ORIGIN);
  SitePermissions.setForPrincipal(principal, "camera", SitePermissions.BLOCK);
  SitePermissions.setForPrincipal(principal, "desktop-notification", SitePermissions.ALLOW);
  FullZoom.enlarge();
  await wait(600);
  out.before = await LimaSiteSettings.changedCount(tab);
  const result = await LimaSiteSettings.reset(tab);
  await wait(600);
  out.count = result.count;
  out.camera = SitePermissions.getForPrincipal(principal, "camera").state === SitePermissions.UNKNOWN;
  out.zoom = Math.round(ZoomManager.getZoomForBrowser(tab.linkedBrowser) * 100);
  out.after = await LimaSiteSettings.changedCount(tab);
  await result.undo();
  await wait(600);
  out.restoredCamera = SitePermissions.getForPrincipal(principal, "camera").state === SitePermissions.BLOCK;
  out.restoredCount = await LimaSiteSettings.changedCount(tab);
  // The site panel offers it, with the site's other data and settings.
  gBrowser.selectedTab = tab;
  await wait(300);
  const { LimaSitePanel } = ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs");
  await LimaSitePanel.open(window);
  await until(() => document.getElementById("lima-site-reset")?.textContent?.includes("("), 3000);
  out.menuLabel = document.getElementById("lima-site-reset")?.textContent;
  out.menuNextTo = document.getElementById("lima-site-reset")?.parentElement?.id;
  await LimaSitePanel.close(window);
  return out;
});
"""


def content_scroll(send, handle, script):
    send("Marionette:SetContext", {"value": "content"})
    send("WebDriver:SwitchToWindow", {"handle": handle})
    value = send("WebDriver:ExecuteScript", {"script": script, "args": []})
    send("Marionette:SetContext", {"value": "chrome"})
    return value.get("value") if isinstance(value, dict) else value


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-browsing-extras-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            chrome = send("WebDriver:GetWindowHandle", {})
            chrome = chrome.get("value", chrome) if isinstance(chrome, dict) else chrome
            run_script(send, "chrome", SETUP, [origin])

            shortcuts = run_script(send, "chrome", SHORTCUTS, [origin])
            expected = {"result": {"url": f"{origin}/home", "switches": False}, "opened": f"{origin}/home",
                        "switch": {"url": f"{origin}/home", "switches": True}, "switched": True, "notWhole": None,
                        "defaults": {"address": "example.org", "word": "example"}, "notice": "Type ex to open example.org",
                        "added": "https://example.org/", "undone": None}
            if shortcuts != expected:
                problems.append(f"website shortcuts: {json.dumps(shortcuts)}")

            split = run_script(send, "chrome", SPLIT, [origin])
            if not (split.get("split") and split.get("on") is True and split.get("outside") is None and split.get("attr")
                    and split.get("menu") == "Stop Scrolling Together"):
                problems.append(f"split view: {split}")
            left, right = split.get("handles", [None, None])
            scrolls = {}
            if left:
                content_scroll(send, left, "window.scrollTo(0, 600);")
                send("WebDriver:SwitchToWindow", {"handle": chrome})
                run_script(send, "chrome", COMMON + "run(async () => { await wait(700); return true; });")
                scrolls["together"] = content_scroll(send, right, "return window.scrollY;")
                if shots:
                    send("WebDriver:SwitchToWindow", {"handle": chrome})
                    (Path(shots) / "split-scroll.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                content_scroll(send, right, "window.scrollBy(0, -200);")
                send("WebDriver:SwitchToWindow", {"handle": chrome})
                run_script(send, "chrome", COMMON + "run(async () => { await wait(700); return true; });")
                scrolls["back"] = content_scroll(send, left, "return window.scrollY;")
                send("WebDriver:SwitchToWindow", {"handle": chrome})
                scrolls["off"] = run_script(send, "chrome", SPLIT_OFF)
                content_scroll(send, left, "window.scrollTo(0, 0);")
                send("WebDriver:SwitchToWindow", {"handle": chrome})
                run_script(send, "chrome", COMMON + "run(async () => { await wait(700); return true; });")
                scrolls["apart"] = content_scroll(send, right, "return window.scrollY;")
                send("WebDriver:SwitchToWindow", {"handle": chrome})
            if scrolls != {"together": 600, "back": 400, "off": False, "apart": 400}:
                problems.append(f"scroll together: {scrolls}")

            preview = run_script(send, "chrome", PREVIEW, [origin])
            if shots:
                (Path(shots) / "tab-preview.png").write_bytes(base64.b64decode(send("WebDriver:TakeScreenshot", {"full": False})["value"]))
            preview_end = run_script(send, "chrome", PREVIEW_END)
            if not (preview.get("pendingBefore") and preview.get("cached") == "data:image/jpeg" and preview.get("picture") == "data:image/jpeg"
                    and preview.get("shown") and preview.get("pendingAfter") and preview_end.get("pending")):
                problems.append(f"tab preview: {preview} {preview_end}")

            glance = run_script(send, "chrome", GLANCE, [origin])
            if glance != {"labels": ["Close Glance (Esc)", "Open as Tab (⌘O)", "Open in Split View"], "opened": True, "commandOffered": True,
                          "escClosed": True, "backOnBase": True, "promoted": True, "notOffered": True}:
                problems.append(f"glance: {glance}")

            reset = run_script(send, "chrome", RESET, [origin])
            if not (reset.get("before") == 3 and reset.get("count") == 3 and reset.get("camera") and reset.get("zoom") == 100
                    and reset.get("after") == 0 and reset.get("restoredCamera") and reset.get("restoredCount") == 3
                    and reset.get("menuLabel") == "Reset Site Settings (3)" and reset.get("menuNextTo") == "lima-site-data"):
                problems.append(f"reset site settings: {reset}")

            print(json.dumps({"shortcuts": shortcuts, "split": split, "scrolls": scrolls, "preview": preview, "glance": glance, "reset": reset}, indent=1))
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Website shortcuts, Scroll Together, cached tab previews, Glance keys and Reset Site Settings work.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
