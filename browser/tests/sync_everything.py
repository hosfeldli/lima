#!/usr/bin/env python3
"""With its switches as they come, sync between Macs syncs exactly three
things, in packaged Lima: the Notebook, the Cookbook and the live pages in
linked containers. Sign-ins and saved passwords have switches, both off
(sync_live.py --sign-ins turns them on). Settings, learned habits, the
container setup, sign-ins and the main Space (its pinned
tabs, folders, Shelf and folder rules) stay on each Mac.

Two Macs are two profiles and runtimes, syncing through Lima's relay
(services/sync-relay/relay.py, run here on a free local port):

  1. Mac A makes a folder with a pinned tab in it and a rule, an Essential,
     a container with a tab and a cookie in it, changes two settings that
     older Lima synced and one security setting, learns a command, sets a
     plain cookie, and turns sync on (a code). The relay's database holds
     only sealed bytes.
  2. Mac B joins with the code in Settings → Sync, which lists five
     switches: Notebook, Cookbook, live pages in linked containers, and, off,
     sharing sign-ins and saved passwords. None
     of A's settings, learned commands, containers, cookies or main Space
     arrive. B makes its own Sync Work, links it to A's in the map, and puts
     a tab and a cookie in it. Then B turns the Cookbook off, changes the
     theme, and pins a tab and adds an Essential of its own.
  3. Mac A again: the link reaches it, so B's tab arrives in A's Sync Work,
     but B's sign-in never does; A's Essential and folder are as they were,
     B's pinned tab, Essential and theme never arrive, and Settings → Sync
     says the Cookbook is off on B.

    python3 browser/tests/sync_everything.py build/Lima.app
"""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

from lima_fixture import Lima
from source_smoke import run_script

PREAMBLE = r"""
const done = arguments[arguments.length - 1];
const args = arguments[0] ?? {};
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { LimaSync } = ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs");
const call = (method, params) => LimaBridge.request(method, params);
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(test, ms = 15000) { const end = Date.now() + ms; for (;;) { const value = await test(); if (value) return value; if (Date.now() > end) return value; await wait(150); } }
const win = Services.wm.getMostRecentWindow("navigator:browser");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const essentials = () => [...win.gBrowser.tabs].filter(tab => tab.hasAttribute("zen-essential")).map(tabURL);
const folderNamed = name => [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === name) ?? null;
(async () => {
  for (let i = 0; i < 120 && !window.limaAttached; i++) await wait(250);
  await until(() => win.gZenWorkspaces?.activeWorkspace && win.gZenFolders, 20000);
"""
END = r"""
})().then(value => done(value ?? null), error => done({ error: String(error), stack: error?.stack }));
"""


MACS_LIST = r"""
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 150 && document.querySelectorAll(".sync-mac").length < 2; i++) await wait(100);
  return { macs: [...document.querySelectorAll(".sync-mac")].map(row => row.textContent),
    cookbook: document.querySelector('.sync-coverage[data-kind="cookbook"]')?.textContent ?? null };
"""

COOKBOOK_SYNC = r"""
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const toggle = () => document.querySelector(".cookbook-sync-toggle");
  for (let i = 0; i < 150 && !toggle(); i++) await wait(100);
  const before = toggle()?.textContent ?? null;
  toggle()?.click();
  for (let i = 0; i < 150 && toggle()?.textContent === before; i++) await wait(100);
  const after = toggle()?.textContent ?? null;
  toggle()?.click();
  for (let i = 0; i < 150 && toggle()?.textContent === after; i++) await wait(100);
  return { before, after, back: toggle()?.textContent === before };
"""


def chrome(lima, body, args=None):
    return run_script(lima.send, "chrome", PREAMBLE + body + END, [args or {}])


def content(lima, script, args=None):
    lima.send("Marionette:SetContext", {"value": "content"})
    try:
        return lima.send("WebDriver:ExecuteAsyncScript", {"script": "const done = arguments[arguments.length - 1]; const args = arguments[0];"
                         "(async () => {" + script + "})().then(v => done(v ?? null), e => done({ error: String(e) }));", "args": [args or {}]})["value"]
    finally:
        lima.send("Marionette:SetContext", {"value": "chrome"})


RELAY = Path(__file__).resolve().parents[2] / "services" / "sync-relay" / "relay.py"


def start_relay(base):
    """Lima's relay on a free local port, its database in `base`."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    process = subprocess.Popen([sys.executable, str(RELAY)], env=dict(os.environ, RELAY_DB=str(base / "relay.db"), HOST="127.0.0.1", PORT=str(port)),
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    process.stdout.readline()
    return process, f"http://127.0.0.1:{port}"


def start(root, sync_dir, again=None):
    """A Lima in `root`; `again` reopens an earlier one's profile and runtime."""
    root.mkdir()
    lima = Lima(APP, root)
    lima.environment["LIMA_SYNC_DIR"] = str(sync_dir)
    lima.environment["LIMA_RELAY_URL"] = RELAY_URL
    if again:
        lima.profile = again / "profile"
        lima.environment["LIMA_DATA_DIR"] = str(again / "runtime")
        lima.environment["LIMA_KEY_FILE"] = str(again / "key")
    lima.start()
    return lima


MAC_A = r"""
Services.prefs.setStringPref("lima.theme", "dark");
Services.prefs.setIntPref("lima.tabs.height", 34);
// A security setting: never synced.
Services.prefs.setStringPref("lima.adblock.allow", JSON.stringify(["sync-test.example"]));
// A folder with a pinned tab in it, and a rule on it.
const folder = win.gZenFolders.createFolder([], { label: "Sync Folder", workspaceId: win.gZenWorkspaces.activeWorkspace });
const pinned = win.gBrowser.addTrustedTab("https://example.org/pinned-a", { createLazyBrowser: true, lazyTabTitle: "Pinned A", inBackground: true });
win.gBrowser.pinTab(pinned);
folder.addTabs([pinned]);
Services.prefs.setStringPref("lima.folders.rules", JSON.stringify([[folder.id, { domain: "example.net" }]]));
// An Essential.
const essential = win.gBrowser.addTrustedTab("https://example.com/essential-a", { createLazyBrowser: true, lazyTabTitle: "Essential A", inBackground: true });
win.gZenPinnedTabManager.addToEssentials(essential);
// A container, and a cookie (neither ever travels).
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
LimaContainers.create(win, { label: "Sync Work", rename: false });
Services.cookies.add("example.com", "/", "lima_sync_secret", "do-not-sync", false, false, false, Date.now() / 1000 + 3600, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
// A tab and a cookie in the container: the tab travels only once it's linked; the cookie never.
const work = [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === "Sync Work");
const workId = LimaContainers.containerOfFolder(work);
LimaContainers.openURL(win, "https://example.org/in-container", workId, { background: true });
Services.cookies.add("example.org", "/", "lima_shared_sid", "shared-sign-in", true, false, false, Date.now() + 3600_000, { userContextId: workId },
  Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
// A learned habit (which stays on this Mac).
await call("learning.setEnabled", { enabled: true });
Services.prefs.setBoolPref("lima.learning.enabled", true);
const learned = await call("learning.record", { kind: "command", query: "sync check", id: "cmd-sync-check", title: "Sync Check" });
// Pair, then sync. Pairing opens the push connection, whose catch-up may
// send first: count every record A sends, whichever sync sends it.
const { LimaBridge: bridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
let total = 0;
const original = bridge.request;
bridge.request = async function (method, params) {
  const answer = await original.call(this, method, params);
  if (method === "sync.publish") total += answer?.sent ?? 0;
  return answer;
};
const { code } = await call("sync.pair", {});
await LimaSync.syncNow(win);
await wait(1500);
bridge.request = original;
const result = { sent: total };
const status = await call("sync.status");
return { code, result, status, learned: learned.learned, essentials: essentials(), folder: !!folderNamed("Sync Folder"),
  pinnedInFolder: pinned.group === folder };
"""

MAC_B_BEFORE = r"""
await call("learning.setEnabled", { enabled: true });
Services.prefs.setBoolPref("lima.learning.enabled", true);
const before = { theme: Services.prefs.getStringPref("lima.theme", ""), allow: Services.prefs.getStringPref("lima.adblock.allow", "") };
return before;
"""

MAC_B_AFTER = r"""
// A on the map, with its containers: that's all a link needs of them.
await until(async () => [...(await LimaSync.currentMap(win)).nodes.values()].some(node => node.mac === args.a && node.name === "Sync Work"), 20000);
// Long enough for anything of A's settings, habits, containers or main Space to have arrived, were it sent.
await LimaSync.syncNow(win);
await wait(1500);
const folder = folderNamed("Sync Folder");
const pinned = [...win.gBrowser.tabs].find(tab => tab.pinned && !tab.hasAttribute("zen-essential") && (tabURL(tab) === "https://example.org/pinned-a"
  || tab.getAttribute("label") === "Pinned A"));
let rules = [];
try { rules = JSON.parse(Services.prefs.getStringPref("lima.folders.rules", "[]")); } catch {}
const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const containers = ContextualIdentityService.getPublicIdentities().map(identity => identity.name);
const cookies = Services.cookies.getCookiesFromHost("example.com", {}).map(cookie => cookie.name);
const boosts = await call("learning.commandBoosts", { query: "sync check" });
// The container setup stays on A: B makes its own Sync Work.
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const arrived = containers.includes("Sync Work");
LimaContainers.create(win, { label: "Sync Work", rename: false });
const work = await until(() => [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === "Sync Work"), 5000);
const workId = work ? LimaContainers.containerOfFolder(work) : 0;
let shared = { before: [], linked: false, arrived };
if (workId) {
  shared.before = (work.tabs ?? []).map(tabURL);
  // Link it to A's Sync Work, and put a tab and a cookie in it.
  const status = await call("sync.status");
  await LimaSync.publish(win, ["macs"], { force: true });
  const map = await LimaSync.currentMap(win);
  const mine = [...map.nodes.values()].find(node => node.mac === status.mac && node.name === "Sync Work");
  const theirs = [...map.nodes.values()].find(node => node.mac === args.a && node.name === "Sync Work");
  await LimaSync.connect(win, mine.id, theirs.id);
  await until(() => JSON.parse(Services.prefs.getStringPref("lima.sync.containers", "{}"))[workId]?.mode === "map", 10000);
  // Opened in the container it's one of its temporary tabs, which stay on
  // this Mac (containers.md); Keep makes it one that syncs.
  const fromB = LimaContainers.openURL(win, "https://example.org/from-b-container", workId, { background: true });
  await until(() => (work.tabs ?? []).some(tab => tabURL(tab) === "https://example.org/from-b-container"), 5000);
  LimaContainers.keep(win, fromB);
  Services.cookies.add("example.org", "/", "lima_b_sid", "b-sign-in", true, false, false, Date.now() + 3600_000, { userContextId: workId },
    Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
  await LimaSync.syncNow(win);
  shared.linked = !!(mine && theirs);
}
return {
  theme: Services.prefs.getStringPref("lima.theme", ""), height: Services.prefs.getIntPref("lima.tabs.height", 0),
  allow: Services.prefs.getStringPref("lima.adblock.allow", ""), essentials: essentials(), folder: !!folder,
  pinnedInFolder: !!pinned && pinned.group === folder, pinnedUnloaded: !!pinned && !pinned.linkedPanel ? true : !!pinned?.hasAttribute("pending"),
  rule: rules.find(([id]) => id === folder?.id)?.[1] ?? null, containers, cookies, boost: boosts["cmd-sync-check"] ?? 0, workId, shared,
};
"""

MAC_B_CHANGE = r"""
// Settings never sync: a theme change here stays here.
Services.prefs.setStringPref("lima.theme", "light");
// The main Space here: a pinned tab and an Essential that stay on B.
const pinnedB = win.gBrowser.addTrustedTab("https://example.org/pinned-b", { createLazyBrowser: true, lazyTabTitle: "Pinned B", inBackground: true });
win.gBrowser.pinTab(pinnedB);
const essentialB = win.gBrowser.addTrustedTab("https://example.com/essential-b", { createLazyBrowser: true, lazyTabTitle: "Essential B", inBackground: true });
win.gZenPinnedTabManager.addToEssentials(essentialB);
const result = await LimaSync.syncNow(win);
return { result, kinds: (await call("sync.status")).kinds };
"""

MAC_A_AGAIN = r"""
const result = await LimaSync.syncNow(win);
// The link reached A: B's tab arrives in A's Sync Work; its sign-in never does.
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const work = [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === "Sync Work");
const workId = work ? LimaContainers.containerOfFolder(work) : 0;
await until(() => (work?.tabs ?? []).some(tab => tabURL(tab) === "https://example.org/from-b-container"), 15000);
await LimaSync.syncNow(win);
await wait(1500);
const shared = { tabs: (work?.tabs ?? []).map(tabURL), cookies: Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: workId })).map(cookie => cookie.name),
  plain: Services.cookies.getCookiesFromHost("example.org", {}).map(cookie => cookie.name) };
await LimaSync.syncNow(win);
await wait(1500);
const pinnedB = [...win.gBrowser.tabs].some(tab => tabURL(tab) === "https://example.org/pinned-b" || tab.getAttribute("label") === "Pinned B");
const folder = folderNamed("Sync Folder");
return { result, essentials: essentials(), pinnedB, folder: !!folder, theme: Services.prefs.getStringPref("lima.theme", ""), shared };
"""

SETTINGS_JOIN = r"""
for (let i = 0; i < 80 && !document.querySelector(".sync-kinds input"); i++) await new Promise(r => setTimeout(r, 100));
const kinds = [...document.querySelectorAll(".sync-kinds input")].map(input => ({ kind: input.dataset.kind, checked: input.checked, disabled: input.disabled }));
const join = document.querySelector(".sync-pair-row input");
join.value = args.code;
document.querySelector(".sync-join").click();
for (let i = 0; i < 200 && !document.querySelector(".sync-code:not([hidden]) code"); i++) await new Promise(r => setTimeout(r, 100));
await new Promise(r => setTimeout(r, 500));
const after = [...document.querySelectorAll(".sync-kinds input")].map(input => ({ kind: input.dataset.kind, checked: input.checked, disabled: input.disabled }));
return { before: kinds, after, status: document.querySelector(".sync-status").textContent, code: document.querySelector(".sync-code code")?.textContent };
"""

SETTINGS_OFF = r"""
const input = document.querySelector('.sync-kinds input[data-kind="cookbook"]');
input.click();
for (let i = 0; i < 40 && input.isConnected; i++) await new Promise(r => setTimeout(r, 100));
await new Promise(r => setTimeout(r, 400));
return document.querySelector('.sync-kinds input[data-kind="cookbook"]')?.checked;
"""


def main(app):
    global APP
    APP = app
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    global RELAY_URL
    with tempfile.TemporaryDirectory(prefix="lse-", dir="/tmp") as base:
        base = Path(base)
        relay, RELAY_URL = start_relay(base)
        drive = base / "CloudDocs"
        drive.mkdir()
        sync_dir = drive / "Lima Notebook Sync"
        lima = None
        try:
            # ---- Mac A
            lima = start(base / "mac-a", sync_dir)
            a = chrome(lima, MAC_A)
            if "error" in a:
                raise RuntimeError(f"Mac A: {a}")
            check(a["result"].get("sent", 0) >= 1, f"Mac A should send its place on the map: {a['result']}")
            check(a["folder"] and a["pinnedInFolder"], "Mac A's folder holds its pinned tab")
            check(a["status"]["paired"], "Mac A is paired")
            check(not sync_dir.exists(), "nothing goes to iCloud Drive any more")
            raw = b"".join(path.read_bytes() for path in base.glob("relay.db*"))
            check(len(raw) > 4096, "the relay holds Mac A's records")
            for secret in (b"Sync Folder", b"essential-a", b"pinned-a", b"lima.theme", b"Sync Work", b"example.net", b"do-not-sync", b"cmd-sync-check",
                           b"shared-sign-in", b"in-container", b"fixture-account"):
                check(secret not in raw, f"the relay holds readable {secret!r}")
            lima.quit()
            lima = None

            # ---- Mac B joins in Settings → Sync
            lima = start(base / "mac-b", sync_dir)
            chrome(lima, MAC_B_BEFORE)
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=sync"})
            lima.send("Marionette:SetContext", {"value": "chrome"})
            joined = content(lima, SETTINGS_JOIN, {"code": a["code"]})
            if not joined or "error" in joined:
                raise RuntimeError(f"joining: {joined}")
            kinds = [entry["kind"] for entry in joined["before"]]
            check(kinds == ["notebook", "cookbook", "containerTabs", "signIns", "passwords"],
                  f"Settings → Sync lists exactly the Notebook, the Cookbook and linked containers' live pages, sign-ins and passwords: {kinds}")
            check(not any(entry["checked"] for entry in joined["before"] + joined["after"] if entry["kind"] in ("signIns", "passwords")),
                  f"sharing sign-ins and passwords is off, paired or not: {joined['after']}")
            check(all(entry["disabled"] for entry in joined["before"]), "the switches wait for pairing")
            check(all(not entry["disabled"] for entry in joined["after"]), f"after joining the switches work: {joined['after']}")
            check(joined.get("code") == a["code"], "B shows the same code")
            b = chrome(lima, MAC_B_AFTER, {"a": a["status"]["mac"]})
            if "error" in b:
                raise RuntimeError(f"Mac B: {b}")
            check(b["theme"] != "dark" and b["height"] != 34, f"A's settings stay on A: {b['theme']} {b['height']}")
            check("sync-test.example" not in b["allow"], "a security setting must not sync")
            check(not b["folder"], "A's main-Space folder stays on A")
            check(not b["pinnedInFolder"], "A's main-Space pinned tab stays on A")
            check("https://example.com/essential-a" not in b["essentials"], f"A's Essential stays on A: {b['essentials']}")
            check(b["rule"] is None, f"A's folder rule stays on A: {b['rule']}")
            check(not b["shared"]["arrived"], f"A's container setup stays on A: {b['containers']}")
            check("lima_sync_secret" not in b["cookies"], "cookies never sync")
            check(not b["boost"], f"A's learned command stays on A: {b['boost']}")
            check(b["workId"], "B makes its own container")
            check("https://example.org/in-container" not in b["shared"]["before"], f"an unlinked container's tabs stay on their Mac: {b['shared']}")
            check(b["shared"]["linked"], f"B links its container to A's: {b['shared']}")
            # B turns the Cookbook off, then changes things.
            off = content(lima, SETTINGS_OFF)
            check(off is False, f"the Cookbook switch turns off: {off}")
            changed = chrome(lima, MAC_B_CHANGE)
            if "error" in changed:
                raise RuntimeError(f"Mac B change: {changed}")
            check(changed["kinds"].get("cookbook") is False, "the runtime keeps the switch off")
            check(sorted(changed["kinds"]) == ["containerTabs", "cookbook", "links", "macs", "passwords", "signIns"], f"the runtime knows no other kind: {changed['kinds']}")
            lima.quit()
            lima = None

            # ---- Mac A again
            lima = start(base / "mac-a-again", sync_dir, again=base / "mac-a")
            again = chrome(lima, MAC_A_AGAIN)
            if "error" in again:
                raise RuntimeError(f"Mac A again: {again}")
            check("https://example.com/essential-a" in again["essentials"], f"A keeps its own Essential: {again['essentials']}")
            check("https://example.com/essential-b" not in again["essentials"], f"B's Essential stays on B: {again['essentials']}")
            check(not again["pinnedB"], "B's main-Space pinned tab stays on B")
            check(again["folder"], "A keeps its own folder")
            check(again["theme"] == "dark", f"B's theme stays on B: {again['theme']}")
            check("https://example.org/from-b-container" in again["shared"]["tabs"], f"A's linked container gets B's tab: {again['shared']}")
            check("lima_b_sid" not in again["shared"]["cookies"], f"B's sign-in never reaches A's linked container: {again['shared']}")
            check("lima_b_sid" not in again["shared"]["plain"], "nor anywhere else on A")
            # Settings → Sync lists both Macs with what each syncs, and says B has the Cookbook off.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=sync"})
            lima.send("Marionette:SetContext", {"value": "chrome"})
            macs = content(lima, MACS_LIST)
            check(isinstance(macs, dict) and len(macs.get("macs", [])) == 2, f"Settings → Sync lists both Macs: {macs}")
            check(isinstance(macs, dict) and any("Syncs" in mac and "Lima 6" in mac for mac in macs.get("macs", [])),
                  f"each Mac says its Lima and what it syncs: {macs}")
            check(isinstance(macs, dict) and "off on" in (macs.get("cookbook") or "").lower(), f"the Cookbook switch says B has it off: {macs}")
            # The Cookbook's own sync choice: the same switch as Settings → Sync.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=cookbook"})
            lima.send("Marionette:SetContext", {"value": "chrome"})
            book = content(lima, COOKBOOK_SYNC)
            check(book == {"before": "Keep on This Mac Only", "after": "Sync with My Other Macs", "back": True},
                  f"the Cookbook turns its sync off and on from its own page: {book}")
            lima.quit()
            lima = None
        finally:
            if lima is not None and getattr(lima, "process", None) is not None:
                lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync everything:\n  " + "\n  ".join(problems))
    print("sync everything: sign-ins and passwords are off until switched on; a linked container's tab went between two Macs through the relay, sealed; "
          "settings, habits, the container setup, sign-ins and the main Space (pinned tabs, folders, Shelf, rules) stayed on each Mac; switches held")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
