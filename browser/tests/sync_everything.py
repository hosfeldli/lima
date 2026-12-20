#!/usr/bin/env python3
"""Sync between Macs for folders, Essentials, pinned tabs, folder rules,
settings, learned habits and the container setup, in packaged Lima.

Two Macs are two profiles and runtimes, signed in to one stand-in iCloud
account (LIMA_ICLOUD_ACCOUNT), syncing through Lima's relay
(services/sync-relay/relay.py, run here on a free local port):

  1. Mac A makes a folder with a pinned tab in it and a rule, an Essential,
     a container, changes two synced settings and one security setting,
     learns a command, sets a cookie, and turns sync on (a code). It shares
     the container with the same container elsewhere, with its sign-ins: a
     tab in it and a cookie in it. The relay's database holds only sealed
     bytes.
  2. Mac B joins with the code in Settings → Sync, which lists every kind
     with a switch. It receives the folder, the pinned tab in it, the rule,
     the Essential, the container (no cookie), the two settings (not the
     security one) and the learned command. Sharing the container there too
     brings its tab and its cookie into B's container, and never the plain
     cookie. Then B turns "Lima settings" off, changes the theme, and
     removes the Essential.
  3. Mac A again: the Essential is no longer one (its tab stays open) and
     the theme stays A's, since B's settings no longer sync.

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
    lima.environment["LIMA_ICLOUD_ACCOUNT"] = "fixture-account"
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
// A container, and a cookie (which must never travel).
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
LimaContainers.create(win, { label: "Sync Work", rename: false });
Services.cookies.add("example.com", "/", "lima_sync_secret", "do-not-sync", false, false, false, Date.now() / 1000 + 3600, {}, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
// Shared with the same container on other Macs, with its sign-ins: a tab and a cookie in it.
const { LimaSync: Sync } = ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs");
const work = [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === "Sync Work");
const workId = LimaContainers.containerOfFolder(work);
LimaContainers.openURL(win, "https://example.org/in-container", workId, { background: true });
Services.cookies.add("example.org", "/", "lima_shared_sid", "shared-sign-in", true, false, false, Date.now() + 3600_000, { userContextId: workId },
  Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
await call("sync.setKind", { kind: "cookies", on: true });
await Sync.containerSettings(win, { action: "set", id: workId, choice: { mode: "same", cookies: true } });
// A learned habit.
await call("learning.setEnabled", { enabled: true });
Services.prefs.setBoolPref("lima.learning.enabled", true);
const learned = await call("learning.record", { kind: "command", query: "sync check", id: "cmd-sync-check", title: "Sync Check" });
// Pair, then sync.
const { code } = await call("sync.pair", {});
const result = await LimaSync.syncNow(win);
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
await until(() => essentials().includes("https://example.com/essential-a") && folderNamed("Sync Folder"), 20000);
const folder = folderNamed("Sync Folder");
const pinned = [...win.gBrowser.tabs].find(tab => tab.pinned && !tab.hasAttribute("zen-essential") && (tabURL(tab) === "https://example.org/pinned-a"
  || tab.getAttribute("label") === "Pinned A"));
let rules = [];
try { rules = JSON.parse(Services.prefs.getStringPref("lima.folders.rules", "[]")); } catch {}
const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const containers = ContextualIdentityService.getPublicIdentities().map(identity => identity.name);
const cookies = Services.cookies.getCookiesFromHost("example.com", {}).map(cookie => cookie.name);
const boosts = await call("learning.commandBoosts", { query: "sync check" });
// Share the container that came over, with its sign-ins.
const work = [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === "Sync Work");
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const workId = work ? LimaContainers.containerOfFolder(work) : 0;
let shared = { tabs: [], cookies: [] };
if (workId) {
  await call("sync.setKind", { kind: "cookies", on: true });
  await LimaSync.containerSettings(win, { action: "set", id: workId, choice: { mode: "same", cookies: true } });
  await LimaSync.containersChanged(win);
  await until(() => (work.tabs ?? []).some(tab => tabURL(tab) === "https://example.org/in-container"), 10000);
  shared = { tabs: (work.tabs ?? []).map(tabURL), cookies: Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: workId })).map(cookie => cookie.name) };
}
return {
  theme: Services.prefs.getStringPref("lima.theme", ""), height: Services.prefs.getIntPref("lima.tabs.height", 0),
  allow: Services.prefs.getStringPref("lima.adblock.allow", ""), essentials: essentials(), folder: !!folder,
  pinnedInFolder: !!pinned && pinned.group === folder, pinnedUnloaded: !!pinned && !pinned.linkedPanel ? true : !!pinned?.hasAttribute("pending"),
  rule: rules.find(([id]) => id === folder?.id)?.[1] ?? null, containers, cookies, boost: boosts["cmd-sync-check"] ?? 0, workId, shared,
};
"""

MAC_B_CHANGE = r"""
// "Lima settings" is off now: a theme change here stays here.
Services.prefs.setStringPref("lima.theme", "light");
const tab = [...win.gBrowser.tabs].find(candidate => candidate.hasAttribute("zen-essential") && tabURL(candidate) === "https://example.com/essential-a");
if (!tab) return { error: "no Essential to remove", essentials: essentials(), labels: [...win.gBrowser.tabs].map(t => [t.label, t.hasAttribute("zen-essential")]) };
win.gZenPinnedTabManager.removeEssentials(tab);
const result = await LimaSync.syncNow(win);
return { result, kinds: (await call("sync.status")).kinds };
"""

MAC_A_AGAIN = r"""
const result = await LimaSync.syncNow(win);
await until(() => !essentials().includes("https://example.com/essential-a"), 10000);
const open = [...win.gBrowser.tabs].some(tab => tabURL(tab) === "https://example.com/essential-a" || tab.getAttribute("label") === "Essential A");
return { result, essentials: essentials(), stillOpen: open, theme: Services.prefs.getStringPref("lima.theme", "") };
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
const input = document.querySelector('.sync-kinds input[data-kind="settings"]');
input.click();
for (let i = 0; i < 40 && input.isConnected; i++) await new Promise(r => setTimeout(r, 100));
await new Promise(r => setTimeout(r, 400));
return document.querySelector('.sync-kinds input[data-kind="settings"]')?.checked;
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
            check(a["result"].get("sent", 0) >= 6, f"Mac A should send its records: {a['result']}")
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
            check(kinds == ["notebook", "folders", "essentials", "pinned", "folderRules", "settings", "learning", "containers", "cookbook", "containerTabs", "cookies"],
                  f"Settings → Sync should list every kind: {kinds}")
            check(all(entry["disabled"] for entry in joined["before"]), "the switches wait for pairing")
            check(all(not entry["disabled"] for entry in joined["after"]), f"after joining the switches work: {joined['after']}")
            check(joined.get("code") == a["code"], "B shows the same code")
            b = chrome(lima, MAC_B_AFTER)
            if "error" in b:
                raise RuntimeError(f"Mac B: {b}")
            check(b["theme"] == "dark" and b["height"] == 34, f"B gets A's synced settings: {b['theme']} {b['height']}")
            check("sync-test.example" not in b["allow"], "a security setting must not sync")
            check(b["folder"], "B gets A's folder")
            check(b["pinnedInFolder"], "B gets A's pinned tab, in its folder")
            check("https://example.com/essential-a" in b["essentials"], f"B gets A's Essential: {b['essentials']}")
            check(b["rule"] == {"domain": "example.net"}, f"B gets the folder's rule: {b['rule']}")
            check("Sync Work" in b["containers"], f"B gets the container: {b['containers']}")
            check("lima_sync_secret" not in b["cookies"], "cookies never sync")
            check(b["boost"] > 0, f"B gets the learned command: {b['boost']}")
            check(b["workId"], "B has the container")
            check("https://example.org/in-container" in b["shared"]["tabs"], f"B's shared container gets A's tab: {b['shared']}")
            check("lima_shared_sid" in b["shared"]["cookies"], f"B's shared container gets A's sign-in: {b['shared']}")
            check("lima_sync_secret" not in b["shared"]["cookies"], "a cookie outside a shared container never travels")
            # B turns "Lima settings" off, then changes things.
            off = content(lima, SETTINGS_OFF)
            check(off is False, f"the settings switch turns off: {off}")
            changed = chrome(lima, MAC_B_CHANGE)
            if "error" in changed:
                raise RuntimeError(f"Mac B change: {changed}")
            check(changed["kinds"].get("settings") is False, "the runtime keeps the switch off")
            lima.quit()
            lima = None

            # ---- Mac A again
            lima = start(base / "mac-a-again", sync_dir, again=base / "mac-a")
            again = chrome(lima, MAC_A_AGAIN)
            if "error" in again:
                raise RuntimeError(f"Mac A again: {again}")
            check("https://example.com/essential-a" not in again["essentials"], f"B's removal reaches A: {again['essentials']}")
            check(again["stillOpen"], "the tab that stopped being an Essential stays open")
            check(again["theme"] == "dark", f"B's theme stays on B once settings sync is off there: {again['theme']}")
            lima.quit()
            lima = None
        finally:
            if lima is not None and getattr(lima, "process", None) is not None:
                lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync everything:\n  " + "\n  ".join(problems))
    print("sync everything: folders, pinned tabs, Essentials, rules, settings, habits, containers and a shared container's tab and sign-in "
          "went between two Macs through the relay, sealed; no other cookies or security settings; switches and removals held")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
