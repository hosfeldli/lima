#!/usr/bin/env python3
"""Standard browser behaviour from the roadmap review, checked in the
packaged browser (each one Zen's or Firefox's, with Lima's pieces on top):

- Find works on a web page, in a PDF, on Lima's own pages and in the pane of
  a split view you're in.
- Downloads: the sidebar panel shows progress, a stopped download offers
  Retry, and a finished one offers Show in Finder.
- Picture-in-Picture is on, with its video menu item.
- Compact mode turns on and off with ⌘S's command.
- A new tab is ready to type in at once.
- A link from another app opens as a tab in your window (Mini Lima is opt-in).
- Add-ons: an unsigned add-on loaded temporarily runs its content script and
  shows its toolbar button; a permanent unsigned install is refused, as in
  Firefox release builds.
- Session restore: after a restart, folders, pinned tabs, split views and
  the tab you were on come back.
- Every window function Lima calls still exists in this Firefox.

  python3 browser/tests/browser_checks.py build/Lima.app
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

from lima_fixture import Lima, run_script
from browser_parity import COMMON


def tiny_pdf(text):
    """A one-page PDF with `text`, written by hand (no dependencies)."""
    stream = f"BT /F1 24 Tf 72 700 Td ({text}) Tj ET".encode()
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
               b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
               b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    return bytes(out)


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        query = parse_qs(urlsplit(self.path).query)
        if path == "/doc.pdf":
            body, kind = tiny_pdf("Lima finds the needle in this PDF"), "application/pdf"
        elif path == "/slow.bin":
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(64 * 1024 * 40))
            self.end_headers()
            try:
                for _ in range(40):
                    self.wfile.write(b"x" * 64 * 1024)
                    self.wfile.flush()
                    time.sleep(0.15)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        else:
            title = query.get("t", ["Page"])[0]
            body = (f"<!doctype html><title>{title}</title><body style='font:20px system-ui'><h1>{title}</h1>"
                    f"<p>There is a needle in {title}.</p><video src='/none.mp4' controls width=320 height=180></video></body>").encode()
            kind = "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


HELPERS = COMMON + r"""
const [ORIGIN, FOLDER] = arguments;
const space = () => gZenWorkspaces.activeWorkspace;
async function open(path, title, select = true) {
  const tab = gBrowser.addTrustedTab(`${ORIGIN}/${path}${title ? `?t=${encodeURIComponent(title)}` : ""}`);
  tab.setAttribute("zen-workspace-id", space());
  if (select) gBrowser.selectedTab = tab;
  await until(() => !tab.hasAttribute("busy") && tab.linkedBrowser.currentURI.spec !== "about:blank", 8000);
  await wait(300);
  return tab;
}
/** Finds `text` in the selected browser, as ⌘F does; resolves to Firefox's result (0 found, 1 not found). */
async function find(text) {
  const bar = await gBrowser.getFindBar();
  bar.open();
  await wait(200);
  const browser = gBrowser.selectedBrowser;
  return new Promise(resolve => {
    // 0 found, 2 found after wrapping around: both "found".
    const original = bar.updateControlState;
    const settle = value => { browser.finder.removeResultListener(listener); bar.updateControlState = original; resolve(value === 2 ? 0 : value); };
    // PDFs: pdf.js reports straight to the find bar.
    bar.updateControlState = function (result, ...rest) { const out = original.call(this, result, ...rest); if (result !== 3) settle(result); return out; };
    const listener = {
      onFindResult(data) { settle(data.result); },
      // PDFs (pdf.js) answer with a count.
      onMatchesCountResult(data) { if (data?.total > 0) settle(0); },
      onHighlightFinished() {}, onCurrentSelection() {},
    };
    browser.finder.addResultListener(listener);
    bar._findField.value = text;
    bar._find(text);
    setTimeout(() => settle(bar._findStatusDesc?.textContent || bar.querySelector(".found-matches")?.textContent || "timeout"), 5000);
  });
}
"""

GLOBALS = HELPERS + r"""
run(async () => {
  await ready();
  // What Lima's modules call on a window (grep "win.name(" in browser/overlay/lima).
  const names = ["OpenBrowserWindow", "openPreferences", "openTrustedLinkIn", "switchToTabHavingURI", "gLazyFindCommand"];
  const missing = names.filter(name => typeof window[name] !== "function");
  if (typeof window.BrowserCommands?.pageInfo !== "function") missing.push("BrowserCommands.pageInfo");
  if (typeof window.SessionWindowUI?.undoCloseTab !== "function") missing.push("SessionWindowUI.undoCloseTab");
  return missing;
});
"""

FIND = HELPERS + r"""
run(async () => {
  const out = {};
  await open("page", "the haystack");
  out.page = await find("needle");
  out.missing = await find("zzzqqq");
  const pdf = await open("doc.pdf", null);
  await wait(2500);
  out.pdf = await find("needle");
  gBrowser.selectedTab = gBrowser.addTrustedTab("about:lima?view=integrations&section=browsing");
  await until(() => gBrowser.selectedBrowser.currentURI.spec.startsWith("about:lima") && !gBrowser.selectedTab.hasAttribute("busy"), 8000);
  await wait(2500);
  out.limaPage = await find("Website shortcuts");
  const left = await open("left", "left page");
  const right = await open("right", "right side", false);
  gZenViewSplitter.splitTabs([left, right], "vsep");
  await until(() => gZenViewSplitter.splitViewActive, 4000);
  gBrowser.selectedTab = right;
  await wait(500);
  out.split = await find("right side");
  out.splitOther = await find("left page");
  gZenViewSplitter.unsplitCurrentView?.();
  (await gBrowser.getFindBar()).close();
  return out;
});
"""

DOWNLOADS = HELPERS + r"""
run(async () => {
  const out = {};
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const list = await Downloads.getList(Downloads.PUBLIC);
  const download = await Downloads.createDownload({ source: `${ORIGIN}/slow.bin`, target: PathUtils.join(FOLDER, "slow.bin") });
  await list.add(download);
  download.start().catch(() => {});
  const button = document.getElementById("lima-downloads");
  await until(() => download.currentBytes > 100000, 8000);
  button.click();
  const row = () => document.querySelector(".lima-downloads-panel .lima-download");
  await until(() => row()?.dataset.state === "running", 3000);
  await wait(400);
  out.running = row()?.dataset.state;
  out.progress = !row()?.querySelector(".lima-download-progress")?.hidden && row()?.querySelector(".lima-download-progress")?.value > 0;
  out.ring = !document.querySelector(".lima-download-ring")?.hidden;
  row().querySelector(".lima-download-action[aria-label='Cancel']").click();
  await until(() => download.stopped && row()?.dataset.state !== "running", 4000);
  await wait(300);
  out.stopped = row()?.dataset.state;
  out.retry = !!row()?.querySelector(".lima-download-action[aria-label='Retry']");
  row().querySelector(".lima-download-action[aria-label='Retry']").click();
  await until(() => download.succeeded, 20000);
  await wait(400);
  out.done = row()?.dataset.state;
  out.reveal = !!row()?.querySelector(".lima-download-action[aria-label='Show in Finder']");
  button.click();
  return out;
});
"""

MISC = HELPERS + r"""
run(async () => {
  const out = {};
  // Picture-in-Picture: Firefox's, on, with the video's menu item.
  out.pip = Services.prefs.getBoolPref("media.videocontrols.picture-in-picture.enabled", false)
    && !!document.getElementById("context-video-pictureinpicture");
  // Compact mode: ⌘S runs Zen's command; again turns it off.
  const compact = () => !!gZenCompactModeManager.preference;
  const before = compact();
  document.getElementById("cmd_zenCompactModeToggle")?.doCommand();
  await until(() => compact() !== before, 3000);
  out.compactOn = compact() !== before;
  await wait(1200);
  document.getElementById("cmd_zenCompactModeToggle")?.doCommand();
  await until(() => compact() === before, 3000);
  out.compactOff = compact() === before;
  // ⌘T is ready to type in at once (Lima Search; a page you choose opens in a new tab).
  const started = performance.now();
  press("t", ["meta"]);
  out.newTabReady = await until(() => document.activeElement?.id === "lima-search-input", 3000);
  out.newTabMs = Math.round(performance.now() - started);
  press("Escape");
  await wait(300);
  // A link from another app is a tab here (Mini Lima is off unless you turn it on).
  const tabs = gBrowser.tabs.length;
  const uri = Services.io.newURI(`${ORIGIN}/external?t=From%20Mail`);
  window.browserDOMWindow.openURI(uri, null, Ci.nsIBrowserDOMWindow.OPEN_DEFAULTWINDOW, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL,
    Services.scriptSecurityManager.getSystemPrincipal());
  await until(() => gBrowser.tabs.length > tabs, 4000);
  await wait(500);
  out.external = gBrowser.tabs.length > tabs && [...Services.wm.getEnumerator("navigator:browser")].every(win => !win.limaMini);
  return out;
});
"""

ADDON = HELPERS + r"""
run(async () => {
  const out = {};
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const dir = PathUtils.join(FOLDER, "addon");
  await IOUtils.makeDirectory(dir);
  await IOUtils.writeUTF8(PathUtils.join(dir, "manifest.json"), JSON.stringify({
    manifest_version: 2, name: "Lima test add-on", version: "1.0",
    browser_specific_settings: { gecko: { id: "lima-test@example.org" } },
    browser_action: { default_title: "Lima test" },
    content_scripts: [{ matches: ["http://127.0.0.1/*"], js: ["content.js"], run_at: "document_end" }],
  }));
  await IOUtils.writeUTF8(PathUtils.join(dir, "content.js"), "document.title = 'Changed by add-on';");
  const addon = await AddonManager.installTemporaryAddon(new FileUtils.File(dir));
  out.installed = addon?.isActive === true;
  const tab = await open("addon", "Before add-on");
  await until(() => tab.label === "Changed by add-on", 5000);
  out.contentScript = tab.label;
  await wait(500);
  out.button = !!document.querySelector("[data-extensionid='lima-test@example.org'], #lima-test_example_org-browser-action");
  out.signatures = Services.prefs.getBoolPref("xpinstall.signatures.required", true);
  // A permanent install of the same unsigned add-on is refused.
  const xpi = PathUtils.join(FOLDER, "addon.xpi");
  const zip = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
  zip.open(new FileUtils.File(xpi), 0x04 | 0x08 | 0x20);
  for (const name of ["manifest.json", "content.js"]) zip.addEntryFile(name, Ci.nsIZipWriter.COMPRESSION_DEFAULT, new FileUtils.File(PathUtils.join(dir, name)), false);
  zip.close();
  const install = await AddonManager.getInstallForFile(new FileUtils.File(xpi));
  out.permanent = install?.error ? "refused" : install?.state === AddonManager.STATE_DOWNLOADED ? "allowed" : `state ${install?.state}`;
  await addon.uninstall();
  return out;
});
"""

BEFORE_RESTART = HELPERS + r"""
run(async () => {
  await ready();
  // Zen opens on a new tab unless "continue where you left off" is on
  // (Settings → General → Open on the tab you were on).
  Services.prefs.setBoolPref("zen.workspaces.continue-where-left-off", true);
  const pinned = await open("pinned", "Pinned page", false);
  gBrowser.pinTab(pinned);
  const kept = await open("folder", "Folder page", false);
  const folder = gZenFolders.createFolder([kept], { label: "Restart folder", workspaceId: space() });
  const left = await open("half-left", "Left half");
  const right = await open("half-right", "Right half", false);
  gBrowser.selectedTab = left;
  gZenViewSplitter.splitTabs([left, right], "vsep");
  await until(() => gZenViewSplitter.splitViewActive, 4000);
  const chosen = await open("chosen", "The tab you were on");
  await wait(2500);
  return { folder: !!folder, split: !!left.group?.hasAttribute("split-view-group"), selected: gBrowser.selectedTab.label };
});
"""

AFTER_RESTART = HELPERS + r"""
run(async () => {
  await ready();
  await until(() => gBrowser.tabs.some(tab => tab.label === "Folder page" || tab.linkedBrowser?.currentURI?.spec?.includes("/folder")), 10000);
  await wait(1500);
  const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
  const find = part => gBrowser.tabs.find(tab => (tabURL(tab) ?? "").includes(part));
  await until(() => find("/half-left")?.group?.hasAttribute("split-view-group"), 8000);
  const folderTab = find("/folder");
  const left = find("/half-left"), right = find("/half-right");
  window.__splitDebug = { left: !!left, group: left?.group?.localName, attrs: left?.group ? [...left.group.attributes].map(a => a.name) : null,
    data: gZenViewSplitter._data?.map(d => d.tabs.map(t => (tabURL(t) ?? "").split("/").pop() + (t.isConnected ? "" : "(gone)"))) };
  return {
    folder: folderTab?.group?.isZenFolder ? folderTab.group.label : null,
    pinned: !!find("/pinned")?.pinned,
    // Zen keeps the split and shows it as one again when you go to it.
    split: await (async () => {
      const kept = !!gZenViewSplitter._data?.some(data => data.tabs.includes(left) && data.tabs.includes(right));
      const before = gBrowser.selectedTab;
      gBrowser.selectedTab = left;
      const shown = await until(() => gZenViewSplitter.splitViewActive, 4000);
      const grouped = !!left?.group?.hasAttribute("split-view-group") && left.group === right?.group;
      gBrowser.selectedTab = before;
      return kept && shown || { kept, shown, grouped, ...window.__splitDebug };
    })(),
    selected: (tabURL(gBrowser.selectedTab) ?? "").includes("/chosen") || tabURL(gBrowser.selectedTab),
  };
});
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-browser-checks-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Page) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        problems, results = [], {}
        try:
            lima.start()
            send = lima.send
            send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})
            args = [origin, folder]
            results["globals"] = run_script(send, "chrome", GLOBALS, args)
            if results["globals"] != []:
                problems.append(f"missing window functions: {results['globals']}")
            results["find"] = run_script(send, "chrome", FIND, args)
            if results["find"] != {"page": 0, "missing": 1, "pdf": 0, "limaPage": 0, "split": 0, "splitOther": 1}:
                problems.append(f"find: {results['find']}")
            results["downloads"] = run_script(send, "chrome", DOWNLOADS, args)
            if results["downloads"] != {"running": "running", "progress": True, "ring": True, "stopped": "failed", "retry": True,
                                        "done": "done", "reveal": True} and results["downloads"].get("stopped") != "stopped":
                problems.append(f"downloads: {results['downloads']}")
            results["misc"] = run_script(send, "chrome", MISC, args)
            misc = results["misc"]
            if not (misc.get("pip") and misc.get("compactOn") and misc.get("compactOff") and misc.get("external") and misc.get("newTabReady")
                    and isinstance(misc.get("newTabMs"), int) and misc["newTabMs"] < 1000):
                problems.append(f"pip, compact mode, new tab or external links: {misc}")
            results["addon"] = run_script(send, "chrome", ADDON, args)
            addon = results["addon"]
            if not (addon.get("installed") and addon.get("contentScript") == "Changed by add-on" and addon.get("button")
                    and addon.get("permanent") == "refused"):
                problems.append(f"add-ons: {addon}")

            # Session restore: Zen's, with Lima's sidebar.
            results["beforeRestart"] = run_script(send, "chrome", BEFORE_RESTART, args)
            lima.quit()
            lima.start()
            results["afterRestart"] = run_script(lima.send, "chrome", AFTER_RESTART, args)
            if results["afterRestart"] != {"folder": "Restart folder", "pinned": True, "split": True, "selected": True}:
                problems.append(f"session restore: {results['afterRestart']}")

            print(json.dumps(results, indent=1))
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Find, downloads, Picture-in-Picture, compact mode, new tabs, external links, add-ons and session restore work.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
