#!/usr/bin/env python3
"""A container's tab is only ever in its container (LimaContainers bringHome).

Every way a tab can get out is tried, in Alice (a container): a tab opened in
it with nothing to say where it came from, a link, a window opened by a page,
one adopted from another window, one unpinned, ungrouped, moved, dragged out
(kept tabs come back where they were), put in an ordinary folder, reopened
after closing, and one sync took out of the tree. Each is watched on every
frame: a page opened in Alice is never drawn outside her. Ordinary tabs and
Essentials stay where they are. Then, with a restart, one left outside by an
older Lima goes home. The box icon opens and closes with her.

  python3 browser/tests/container_home.py build/Lima.app [screenshot folder]
"""
import base64
from http.server import ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading

from container_tabs import Pages
from containers import COMMON
from lima_fixture import Lima, run_script

CHECK = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  for (let i = 0; i < 100 && !window.limaContainersReady; i++) await wait(100);
  const folder = LimaContainers.create(window, { label: "Alice", rename: false }), id = LimaContainers.containerOfFolder(folder);
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const out = { id };
  const outside = () => gBrowser.tabs.filter(tab => Number(tab.getAttribute("usercontextid")) === id && !tab.closing && !tab.hasAttribute("zen-essential") && !folder.contains(tab));
  const add = (path, extra = {}) => gBrowser.addTab(`${origin}/${path}`, { triggeringPrincipal: system, userContextId: id, skipAnimation: true, ...extra });
  const settle = async (ms = 500) => { await wait(ms); };
  // Drawn outside on any frame while `act` runs?
  const watched = async (name, act, ms = 500) => {
    let seen = 0, on = true;
    const look = () => { if (!on) return; if (outside().some(tab => tab.getBoundingClientRect().height > 0)) seen++; requestAnimationFrame(look); };
    requestAnimationFrame(look);
    const tab = await act();
    await settle(ms);
    on = false;
    out[name] = { home: outside().length === 0 && (!tab?.isConnected || folder.contains(tab)), seen, temporary: !!tab?.hasAttribute?.("lima-container-temp") };
    return tab;
  };

  const plain = gBrowser.addTab(origin + "/plain", { triggeringPrincipal: system, skipAnimation: true });
  gBrowser.selectedTab = plain;
  await settle();

  await watched("opened with no word of where from", () => add("one"));
  await watched("opened and shown", () => { const tab = add("two"); gBrowser.selectedTab = tab; return tab; });
  await watched("unloaded", () => add("lazy", { createLazyBrowser: true, lazyTabTitle: "Lazy" }), 2200);
  await watched("a link", () => { gBrowser.selectedTab = plain; openTrustedLinkIn(origin + "/linked", "tab", { userContextId: id }); return gBrowser.selectedTab; });

  const kept = add("kept"), other = add("other");
  folder.addTabs([kept, other]);
  for (const tab of [kept, other]) LimaContainers.markTemporary(tab, false);
  await settle();
  const at = tab => [...folder.querySelectorAll(".tabbrowser-tab:not([zen-empty-tab])")].indexOf(tab);
  const place = at(kept);
  await watched("dragged out", async () => {
    kept.dispatchEvent(new DragEvent("dragstart", { bubbles: true }));
    gBrowser.ungroupTab(kept); gBrowser.unpinTab(kept);
    kept.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    return kept;
  });
  out.dragged = { place: at(kept) === place };
  await watched("unpinned", () => { gBrowser.unpinTab(other); return other; });
  await watched("ungrouped", () => { gBrowser.ungroupTab(other); return other; });
  const shed = gZenFolders.createFolder([], { label: "Shed", renameFolder: false });
  await watched("put in an ordinary folder", () => { shed.addTabs([other]); return other; });
  await watched("closed and reopened", async () => { const gone = await load(origin + "/again", id, { select: false }); await settle(900);
    const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
    await TabStateFlusher.flush(gone.linkedBrowser);
    gBrowser.removeTab(gone, { animate: false }); for (let i = 0; i < 40 && !SessionStore.getClosedTabCount(window); i++) await wait(100); return SessionStore.undoCloseTab(window, 0); }, 2600);
  await watched("a kept tab closed and reopened", async () => { const gone = await load(origin + "/keeper", id, { select: false }); LimaContainers.markTemporary(gone, false); await settle(900);
    const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
    await TabStateFlusher.flush(gone.linkedBrowser);
    const had = SessionStore.getClosedTabCount(window);
    gBrowser.removeTab(gone, { animate: false }); for (let i = 0; i < 40 && SessionStore.getClosedTabCount(window) === had; i++) await wait(100); return SessionStore.undoCloseTab(window, 0); }, 2600);
  await watched("sync took it out of the tree", () => { LimaContainers.leaveOpen(window, kept); return kept; });

  // None of it is worth a message in the sidebar.
  out.messages = [...document.querySelectorAll(".lima-toast")].map(node => node.textContent.replace(/\s+/g, " ").trim());
  const essential = add("essential");
  gZenPinnedTabManager.addToEssentials(essential, { replicating: true });
  await settle(900);
  out.essential = essential.hasAttribute("zen-essential") && !folder.contains(essential);
  out.plain = plain.isConnected && !folder.contains(plain);

  // The icon: a box, and it moves between closed and open.
  const icon = () => { const style = getComputedStyle(folder.querySelector(":scope > .tab-group-label-container > .tab-group-folder-icon"), "::after"); return { image: style.maskImage, at: style.maskPosition, size: style.maskSize, time: style.transitionDuration }; };
  folder.collapsed = false; await settle(900); out.open = icon();
  folder.collapsed = true; await settle(900); out.closed = icon();
  out.end = getComputedStyle(folder.querySelector(":scope > .tab-group-label-container"), "::after").maskImage;
  gBrowser.selectedTab = plain;
  // The header counts every temporary tab, and none sits above it.
  const rows = LimaContainers.rows(folder);
  out.rows = { list: rows.map(row => [row.id.label, row.temporary]), count: Number(folder.querySelector(".lima-tabs-head-count")?.textContent),
    // A title is in the middle of its row, or lifted for a second line that shows.
    lifted: rows.filter(({ id: tab }) => { const label = tab.querySelector?.(".tab-label"), line = tab.querySelector?.(".zen-tab-sublabel");
      return label && getComputedStyle(label).transform !== "none" && getComputedStyle(label).transform !== "matrix(1, 0, 0, 1, 0, 0)" && getComputedStyle(line).display === "none"; }).map(row => row.id.label) };

  // As an older Lima left one: outside, with the guard not looking.
  window.limaContainersReady = false;
  add("stray");
  await settle(1900);
  out.left = outside().length;
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

AFTER = COMMON + r"""
const [id, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  for (let i = 0; i < 150 && !window.limaContainersReady; i++) await wait(100);
  await wait(2500);
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const folder = LimaContainers.folderFor(window, id);
  const mine = gBrowser.tabs.filter(tab => Number(tab.getAttribute("usercontextid")) === id && !tab.hasAttribute("zen-essential"));
  return { count: mine.length, outside: mine.filter(tab => !folder?.contains(tab)).length };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

SHOW = COMMON + r"""
const [id, open, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
(async () => {
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  LimaContainers.folderFor(window, id).collapsed = !open;
  await wait(900);
  const box = document.getElementById("navigator-toolbox"), scale = 3, canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  const rect = box.getBoundingClientRect();
  const bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(new DOMRect(rect.x, rect.y, rect.width, Math.min(rect.height, 520)), scale, "white");
  canvas.width = bitmap.width; canvas.height = bitmap.height; canvas.getContext("2d").drawImage(bitmap, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1];
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def main(app, shots=None):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    problems = []

    def check(ok, message, what=""):
        print(("ok   " if ok else "FAIL ") + message + ("" if ok else f": {what}"), flush=True)
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lima-home-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            got = run_script(lima.send, "chrome", CHECK, [f"http://127.0.0.1:{server.server_port}"])
            if got.get("error"):
                raise RuntimeError(got["error"])
            if shots:
                Path(shots).mkdir(parents=True, exist_ok=True)
                for name, open_ in (("open", True), ("closed", False)):
                    data = run_script(lima.send, "chrome", SHOW, [got["id"], open_])
                    if isinstance(data, str):
                        (Path(shots) / f"container-{name}.png").write_bytes(base64.b64decode(data))
                    else:
                        print(data)
            lima.quit()
            lima.start()
            after = run_script(lima.send, "chrome", AFTER, [got["id"]])
        finally:
            lima.shut_down()
            server.shutdown()
    for name, item in got.items():
        if isinstance(item, dict) and "home" in item:
            check(item["home"], f"{name}: it's in its container", item)
            if name in ("opened with no word of where from", "opened and shown", "a link"):
                check(item["seen"] == 0, f"{name}: never drawn outside it", item)
    check(got["dragged"] == {"place": True}, "a kept tab dragged out goes back where it was", got["dragged"])
    check(not got["dragged out"]["temporary"], "and it's still kept", got["dragged out"])
    check(not got["messages"], "opening tabs in a container shows no message", got["messages"])
    check(got["essential"], "an Essential stays an Essential")
    check(got["plain"], "an ordinary tab stays where it is")
    check("container-lid" in got["open"]["image"] and got["open"]["at"] != got["closed"]["at"] and got["open"]["size"] != got["closed"]["size"], "the folder icon is the box, open and closed", [got["open"], got["closed"]])
    check("container" not in got["end"], "and it's not drawn a second time at the row's end", got["end"])
    kinds = [temporary for _, temporary in got["rows"]["list"]]
    check(kinds == sorted(kinds) and got["rows"]["count"] == sum(kinds), "its Tabs header is above every temporary tab and counts them", got["rows"])
    check(got["closed and reopened"]["temporary"], "a temporary tab closed and reopened is still temporary", got["closed and reopened"])
    check(not got["a kept tab closed and reopened"]["temporary"], "and a kept one is still kept", got["a kept tab closed and reopened"])
    check(not got["rows"]["lifted"], "titles sit in the middle of their rows", got["rows"]["lifted"])
    check(got["left"] == 1 and after.get("outside") == 0 and after.get("count", 0) > 3, "one an older Lima left outside goes home at the next start", [got["left"], after])
    if problems:
        raise SystemExit("\n".join(problems))
    print("container home: a container's tabs are only ever in it")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "build/Lima.app").resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
