#!/usr/bin/env python3
"""Two Macs syncing at once, in packaged Lima: structure, quiet, removals, Turn Off,
and a main Space that never syncs.

Two profiles and runtimes run side by side, syncing through Lima's relay
(services/sync-relay/relay.py on a free local port), each hearing the
other's changes pushed, as two real Macs do:

  1. Mac A has a main Space with structure (Work ▸ Clients, pinned tabs
     around them, an Essential), a folder a Lima 5 AI workspace became, a
     hidden Space with a pinned tab, and a container Bank with structure:
     Statements ▸ Old (closed), tabs in each, in an order. Mac B has its own
     pinned tab and Essential, and a container Money.
  2. They pair, and B links Money to A's Bank in the map: Money becomes
     Bank's tree exactly (folders inside folders, which tab is in which, the
     order, Old closed). Neither Mac's main Space reaches the other: no
     folder, pinned tab or Essential crosses, and neither do the AI
     workspace's folder or the hidden Space's tab.
  3. Quiet: once settled, neither Mac writes to the relay for 20 seconds
     (the two used to answer each other for ever).
  4. A reorders Bank and moves tabs between its folders; B follows, pushed,
     without a Sync Now, and both go quiet again. B closes a tab in Money:
     it leaves A's Bank and doesn't come back.
  5. Real time: a tab A adds to Bank shows in Money within a second and a
     half; a tab A pins in its main Space never reaches B. Browsing inside
     a container's tab changes nothing on either Mac (a pinned tab syncs by
     the page it's pinned to). A note made on
     A, an edit to it and a new name reach B as quickly, and an edit made
     on B shows in A's editor while you're typing there, merged with what
     you typed.
  6. B turns sync off in Settings → Sync: its logs leave the relay, A's
     map no longer shows it, and a tab A adds to Bank next doesn't reach B.
     B joins again with A's code, links Money again and gets it.

    python3 browser/tests/sync_live.py build/Lima.app
"""
import json
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

import sync_everything as harness
from sync_everything import chrome, content, start, start_relay

COMMON = r"""
const { LimaZen } = ChromeUtils.importESModule("resource://lima/LimaZenAdapter.sys.mjs");
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const { putAt } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const { LimaNotebookSync } = ChromeUtils.importESModule("resource://lima/LimaNotebookSync.sys.mjs");
const main = () => win.gZenWorkspaces.activeWorkspace;
const groups = () => [...win.gBrowser.tabGroups].filter(group => group.isZenFolder);
const named = (name, inside = null) => groups().find(group => group.label === name && (!inside || group.parentElement?.closest("zen-folder") === inside)) ?? null;
function lazyTab(url, title, userContextId = 0, space = main()) {
  const tab = win.gBrowser.addTrustedTab(url, { createLazyBrowser: true, lazyTabTitle: title, inBackground: true, userContextId });
  LimaZen.moveTabToSpace(win, tab, space);
  return tab;
}
function pin(url, title) { const tab = lazyTab(url, title); win.gBrowser.pinTab(tab); return tab; }
function folderIn(label, parent = null, collapsed = false) {
  const folder = win.gZenFolders.createFolder([], { label, workspaceId: main(), collapsed });
  if (parent) putAt(win, folder, { parent: parent.id, space: main(), pinned: true, before: [], after: [] });
  return folder;
}
/** The main Space's own tabs: pinned or Essentials, in no container. */
const mainTabs = () => [...win.gBrowser.tabs].filter(tab => !tab.closing && (tab.pinned || tab.hasAttribute("zen-essential")) && !tab.userContextId).map(tabURL);
const mainFolders = () => groups().filter(group => !LimaContainers.isContainer(group) && !group.closest?.("[lima-container]") && !containerOf(group)).map(group => group.label);
const containerOf = group => { for (let node = group.parentElement; node; node = node.parentElement) if (node.isZenFolder && LimaContainers.isContainer(node)) return node; return null; };
const containerFolder = name => groups().find(group => group.label === name && LimaContainers.isContainer(group)) ?? null;
function containerShape(name) {
  const folder = containerFolder(name);
  if (!folder) return null;
  const out = [];
  const walk = (home, path) => {
    for (const node of home.children) {
      if (node.isZenFolder) { out.push(`▸${[...path, node.label].join("/")}${node.collapsed ? " (closed)" : ""}`); walk(node.groupContainer ?? node, [...path, node.label]); }
      else if (node.localName === "tab" && !node.hasAttribute("zen-empty-tab")) out.push(`·${path.join("/")} ${tabURL(node)}${node.userContextId === LimaContainers.containerOfFolder(folder) ? "" : " (other container)"}`);
    }
  };
  walk(folder.groupContainer ?? folder, []);
  return out;
}
const hasTab = url => [...LimaZen.allTabs(win)].some(tab => tabURL(tab) === url || tab.getAttribute("label") === url);
"""

MAC_A = r"""
const work = folderIn("Work");
const clients = folderIn("Clients", work, true);
pin("https://example.org/top-1", "Top 1");
work.addTabs([pin("https://example.org/work-mail", "Mail")]);
clients.addTabs([pin("https://example.org/client-acme", "Acme"), pin("https://example.org/client-zed", "Zed")]);
work.addTabs([pin("https://example.org/work-docs", "Docs")]);
clients.collapsed = true;
pin("https://example.org/top-2", "Top 2");
win.gZenPinnedTabManager.addToEssentials(lazyTab("https://example.org/essential-a", "Essential A"));
// What never syncs: a folder a Lima 5 AI workspace became, and a hidden Space.
const ai = folderIn("Launch research");
ai.addTabs([pin("https://example.org/ai-workspace-tab", "AI workspace tab")]);
Services.prefs.setStringPref("lima.migration.workspaceFolderMap", JSON.stringify({ "ws-1": { folder: ai.id } }));
const home = main();
const hidden = await win.gZenWorkspaces.createAndSaveWorkspace("Old Workspace", undefined, true);
// The hardest case: a tab Zen tagged with the hidden Space, sitting in this sidebar.
pin("https://example.org/hidden-space-tab", "Hidden").setAttribute("zen-workspace-id", hidden.uuid);
if (main() !== home) await LimaZen.changeSpace(win, home);
// A container with structure: Statements ▸ Old (closed), tabs in each, in order.
LimaContainers.create(win, { label: "Bank", rename: false });
const bank = await until(() => containerFolder("Bank"), 5000);
const bankId = LimaContainers.containerOfFolder(bank);
const statements = win.gZenFolders.createFolder([], { label: "Statements", workspaceId: main() });
putAt(win, statements, { parent: bank.id, space: main(), pinned: true, before: [], after: [] });
statements.addTabs([lazyTab("https://example.org/bank-jan", "Jan", bankId), lazyTab("https://example.org/bank-feb", "Feb", bankId)]);
const old = win.gZenFolders.createFolder([], { label: "Old", workspaceId: main() });
putAt(win, old, { parent: statements.id, space: main(), pinned: true, before: [], after: [] });
old.addTabs([lazyTab("https://example.org/bank-2019", "2019", bankId), lazyTab("https://example.org/bank-2020", "2020", bankId)]);
old.collapsed = true;
bank.addTabs([lazyTab("https://example.org/bank-home", "Bank home", bankId)]);
const { code } = await call("sync.pair", {});
await LimaSync.syncNow(win);
const status = await call("sync.status");
const hiddenTab = [...win.gBrowser.tabs].find(tab => tabURL(tab) === "https://example.org/hidden-space-tab");
return { code, mac: status.mac, main: mainTabs(), folders: mainFolders(), bank: containerShape("Bank"), hiddenMade: !!hidden?.uuid, home, active: main(),
  hiddenSpace: !!hiddenTab && hiddenTab.getAttribute("zen-workspace-id") !== home, closed: !!named("Old")?.collapsed };
"""

MAC_B_JOIN = r"""
pin("https://example.org/from-b", "From B");
win.gZenPinnedTabManager.addToEssentials(lazyTab("https://example.org/essential-b", "Essential B"));
LimaContainers.create(win, { label: "Money", rename: false });
await until(() => containerFolder("Money"), 5000);
await call("sync.pair", { code: args.code });
await LimaSync.syncNow(win);
const status = await call("sync.status");
// Link Money here to A's Bank, the one kind of link there is.
const map = await until(async () => { const found = await LimaSync.currentMap(win); return [...found.nodes.values()].some(node => node.mac === args.a && node.name === "Bank") ? found : null; }, 20000);
const money = [...map.nodes.values()].find(node => node.mac === status.mac && node.name === "Money");
const bank = [...map.nodes.values()].find(node => node.mac === args.a && node.name === "Bank");
const types = [...new Set([...map.nodes.values()].map(node => node.type))];
await LimaSync.connect(win, money.id, bank.id);
return { mac: status.mac, types, linked: !!(money && bank) };
"""

STATE = r"""
await wait(args.settle ?? 0);
return { main: mainTabs(), folders: mainFolders(), containers: { Bank: containerShape("Bank"), Money: containerShape("Money") },
  ai: hasTab("https://example.org/ai-workspace-tab"), hidden: hasTab("https://example.org/hidden-space-tab"),
  aiFolder: !!named("Launch research"), status: await call("sync.status", { quick: true }) };
"""

A_REARRANGE = r"""
// In Bank: Bank home moves to the top of Statements, Feb goes to Bank's end, and Old opens.
const bank = containerFolder("Bank"), statements = named("Statements"), old = named("Old");
const find = url => [...win.gBrowser.tabs].find(tab => tabURL(tab) === url);
const { rowKey } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const firstIn = [...(statements.groupContainer ?? statements).children].find(node => node.localName === "tab" || node.isZenFolder);
putAt(win, find("https://example.org/bank-home"), { parent: statements.id, space: main(), pinned: true, before: [rowKey(firstIn)], after: [] });
putAt(win, find("https://example.org/bank-feb"), { parent: bank.id, space: main(), pinned: true, before: [], after: [] });
old.collapsed = false;
LimaSync.publishSoon();
await wait(300);
return containerShape("Bank");
"""

B_CLOSE = r"""
const money = containerFolder("Money");
const tab = (money?.tabs ?? []).find(candidate => tabURL(candidate) === "https://example.org/bank-jan");
if (!tab) return { error: "no Jan tab in Money on B", money: containerShape("Money") };
win.gBrowser.removeTab(tab, { animate: false });
LimaSync.publishSoon();
return containerShape("Money");
"""

# ---- Real time

A_PIN_NOW = r"""
const at = Date.now();
pin(args.url, "Fast");
if (args.essential) win.gZenPinnedTabManager.addToEssentials(lazyTab(args.essential, "Fast Essential"));
const folder = args.folder ? folderIn(args.folder) : null;
LimaSync.publishSoon();
return at;
"""

A_BANK_NOW = r"""
const bank = containerFolder("Bank");
const at = Date.now();
bank.addTabs([lazyTab(args.url, "Fast bank", LimaContainers.containerOfFolder(bank))]);
return at;
"""

B_SEES = r"""
const seen = () => (containerShape(args.container ?? "Money") ?? []).some(row => row.endsWith(" " + args.url));
await until(seen, 10000);
return seen() ? Date.now() : null;
"""

A_BROWSE_PINNED = r"""
// Browse away inside a pinned tab: what it's pinned to stays, so nothing changes elsewhere.
const tab = [...win.gBrowser.tabs].find(candidate => tabURL(candidate) === args.url || candidate._zenPinnedInitialState?.entry?.url === args.url);
if (!tab) return { error: `no ${args.url} tab` };
const pinnedTo = tab._zenPinnedInitialState?.entry?.url ?? null;
win.gBrowser.selectedTab = tab;
tab.linkedBrowser.fixupAndLoadURIString("about:robots", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
await until(() => tab.linkedBrowser.currentURI?.spec === "about:robots", 10000);
await wait(2500);
// What sync sends for the linked containers: the pages tabs are pinned to.
const sent = (await LimaSync.collect.containerTabs(win)).flatMap(record => (record.v?.items ?? []).filter(item => !item.folder).map(item => item.url));
return { pinnedTo, now: tab.linkedBrowser.currentURI?.spec, tree: sent };
"""

NOTES_ON = r"""
// The Notebook switch in the Sync window.
await LimaNotebookSync.enable("");
return (await LimaNotebookSync.status()).enabled;
"""

A_NOTE = r"""
const status = await LimaNotebookSync.status();
if (!status.enabled) return { error: `notes sync is off on A: ${JSON.stringify(status)}` };
const note = await call("notes.create", { title: "Live", markdown: "# Live\n\nFrom A.\n" });
return { id: note.id, at: Date.now() };
"""

B_NOTE_SEES = r"""
const ok = note => (args.has ?? []).every(text => (note.markdown ?? "").includes(text)) && (!args.title || note.title === args.title);
const has = async () => { const note = await call("notes.get", { id: args.id }).catch(() => null); return note && ok(note) ? note : null; };
const note = await until(has, 10000);
return note ? { at: Date.now(), markdown: note.markdown, title: note.title } : null;
"""

A_NOTE_EDIT = r"""
const note = await call("notes.get", { id: args.id });
const at = Date.now();
await call("notes.apply", { id: args.id, baseRevision: note.revision, author: "user", edits: args.edits });
return at;
"""

B_PREPEND = r"""
// An edit on B to the note as B has it now (A's typing included).
const note = await call("notes.get", { id: args.id });
const at = Date.now();
await call("notes.apply", { id: args.id, baseRevision: note.revision, author: "user",
  edits: [{ setMarkdown: { _0: note.markdown.replace("From A.", "Written on B first. From A.") } }] });
return { at, had: note.markdown };
"""

NOW = "return Date.now();"

FRONT = r"""
// The note's tab is the one in front (A last showed its pinned tab).
const tab = await until(() => [...win.gBrowser.tabs].find(candidate => candidate.linkedBrowser?.currentURI?.spec?.startsWith("about:lima?note=")), 10000);
if (tab) win.gBrowser.selectedTab = tab;
await wait(500);
return !!tab;
"""


A_TYPE = r"""
// A's editor, with the cursor at the end, typing.
const pm = await (async () => { for (let i = 0; i < 100; i++) { const found = document.querySelector(".ProseMirror"); if (found) return found; await new Promise(r => setTimeout(r, 100)); } return null; })();
if (!pm) return { error: "no editor" };
await new Promise(r => setTimeout(r, 1500));
pm.focus();
const range = document.createRange();
range.selectNodeContents(pm.lastElementChild);
range.collapse(false);
const selection = getSelection();
selection.removeAllRanges();
selection.addRange(range);
document.execCommand("insertText", false, " typed on A");
return { focused: document.activeElement === pm || pm.contains(document.activeElement), visibility: document.visibilityState, hasFocus: document.hasFocus() };
"""

A_EDITOR_SHOWS = r"""
const pm = document.querySelector(".ProseMirror");
const end = Date.now() + 10000;
while (Date.now() < end && !(pm?.textContent ?? "").includes(args.text)) await new Promise(r => setTimeout(r, 100));
return { at: Date.now(), text: pm?.textContent ?? "", focused: !!pm && (document.activeElement === pm || pm.contains(document.activeElement)) };
"""

TURN_OFF = r"""
for (let i = 0; i < 80 && !document.querySelector(".sync-turn-off:not([hidden])"); i++) await new Promise(r => setTimeout(r, 100));
document.querySelector(".sync-turn-off").click();
for (let i = 0; i < 40 && !document.querySelector(".sync-confirm-off"); i++) await new Promise(r => setTimeout(r, 50));
const warning = document.querySelector(".sync-off-confirm span")?.textContent ?? "";
document.querySelector(".sync-confirm-off").click();
for (let i = 0; i < 100 && !/off/i.test(document.querySelector(".sync-status")?.textContent ?? ""); i++) await new Promise(r => setTimeout(r, 100));
await new Promise(r => setTimeout(r, 300));
return { warning, status: document.querySelector(".sync-status").textContent, pairVisible: !document.querySelector(".sync-pair-row")?.hidden,
  turnOffHidden: !!document.querySelector(".sync-turn-off")?.hidden };
"""

A_AFTER_OFF = r"""
const bank = containerFolder("Bank");
bank.addTabs([lazyTab("https://example.org/after-b-left", "After B left", LimaContainers.containerOfFolder(bank))]);
LimaSync.publishSoon();
await wait(4500);
const { macs } = await LimaSync.mapState(win);
return { macs: macs.length, sent: true };
"""

B_REJOIN = r"""
await call("sync.pair", { code: args.code });
await LimaSync.syncNow(win);
// Turning off forgot the link: draw it again.
const status = await call("sync.status");
const map = await until(async () => { const found = await LimaSync.currentMap(win); return [...found.nodes.values()].some(node => node.mac === args.a && node.name === "Bank") ? found : null; }, 20000);
const money = [...map.nodes.values()].find(node => node.mac === status.mac && node.name === "Money");
const bank = [...map.nodes.values()].find(node => node.mac === args.a && node.name === "Bank");
if (money && bank) await LimaSync.connect(win, money.id, bank.id);
await until(() => (containerShape("Money") ?? []).some(row => row.endsWith(" https://example.org/after-b-left")), 20000);
return { money: containerShape("Money"), status: await call("sync.status") };
"""


def relay_again(base, url):
    """The relay back on the same port and database, as after a restart."""
    import os
    import subprocess
    port = url.rsplit(":", 1)[1]
    process = subprocess.Popen([sys.executable, str(harness.RELAY)], env=dict(os.environ, RELAY_DB=str(base / "relay.db"), HOST="127.0.0.1", PORT=port),
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    process.stdout.readline()
    return process


def relay_rows(base):
    with sqlite3.connect(base / "relay.db", timeout=5) as db:
        batches = db.execute("SELECT COUNT(*) FROM batches").fetchone()[0]
        devices = db.execute("SELECT COUNT(DISTINCT device) FROM streams").fetchone()[0]
    return batches, devices


def wait_for(test, seconds=25, every=1.0):
    end = time.time() + seconds
    while True:
        value = test()
        if value or time.time() > end:
            return value
        time.sleep(every)


def main(app):
    harness.APP = app
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lsl-", dir="/tmp") as base:
        base = Path(base)
        relay, harness.RELAY_URL = start_relay(base)
        drive = base / "CloudDocs"
        drive.mkdir()
        sync_dir = drive / "Lima Notebook Sync"
        a = b = None
        try:
            a = start(base / "mac-a", sync_dir)
            b = start(base / "mac-b", sync_dir)
            made = chrome(a, COMMON + MAC_A)
            if not made or "error" in made:
                raise RuntimeError(f"Mac A: {made}")
            check(made["active"] == made["home"], f"A stays on its sidebar: {made}")
            check(made["hiddenSpace"] and made["closed"], f"the hidden Space's tab is in it, and Old is closed: {made}")
            joined = chrome(b, COMMON + MAC_B_JOIN, {"code": made["code"], "a": made["mac"]})
            if not joined or "error" in joined:
                raise RuntimeError(f"Mac B join: {joined}")
            check(joined["linked"], f"B links Money to A's Bank: {joined}")
            check(joined["types"] == ["container"], f"the map has only containers: {joined['types']}")

            # ---- Structure: the linked containers match, and the main Spaces stay apart.
            def matched():
                sa, sb = chrome(a, COMMON + STATE), chrome(b, COMMON + STATE)
                ok = sb["containers"]["Money"] == [row.replace(" (other container)", "") for row in (sa["containers"]["Bank"] or [])]
                return (sa, sb) if ok else None
            pair = wait_for(matched, 40, 2)
            sa, sb = pair or (chrome(a, COMMON + STATE), chrome(b, COMMON + STATE))
            check(pair is not None, f"Money matches Bank:\n    Bank {sa['containers']['Bank']}\n    Money {sb['containers']['Money']}")
            check(sb["containers"]["Money"] == ["▸Statements", "·Statements https://example.org/bank-jan", "·Statements https://example.org/bank-feb",
                                                "▸Statements/Old (closed)", "·Statements/Old https://example.org/bank-2019",
                                                "·Statements/Old https://example.org/bank-2020", "· https://example.org/bank-home"],
                  f"Money has Bank's folders inside folders, its tabs in order and Old closed, in Money: {sb['containers']['Money']}")
            time.sleep(4)
            sa, sb = chrome(a, COMMON + STATE), chrome(b, COMMON + STATE)
            mine_a = {"https://example.org/top-1", "https://example.org/top-2", "https://example.org/work-mail", "https://example.org/client-acme",
                      "https://example.org/essential-a"}
            check(mine_a <= set(sa["main"]), f"A keeps its main Space: {sa['main']}")
            check(not (mine_a & set(sb["main"])) and not any("example.org/top" in url or "client-" in url for url in sb["main"]),
                  f"none of A's main Space reaches B: {sb['main']}")
            check({"https://example.org/from-b", "https://example.org/essential-b"} <= set(sb["main"]), f"B keeps its main Space: {sb['main']}")
            check("https://example.org/from-b" not in sa["main"] and "https://example.org/essential-b" not in sa["main"],
                  f"none of B's main Space reaches A: {sa['main']}")
            check("Work" not in sb["folders"] and "Clients" not in sb["folders"], f"A's main-Space folders stay on A: {sb['folders']}")
            check(not sb["ai"] and not sb["aiFolder"], "the folder an AI workspace became never syncs")
            check(not sb["hidden"], "a hidden Space's tabs never sync")

            # ---- Quiet: nothing more goes to the relay.
            time.sleep(6)
            before = relay_rows(base)
            time.sleep(20)
            after = relay_rows(base)
            check(after[0] == before[0], f"settled Macs stay quiet: {before[0]} → {after[0]} writes in 20 s")

            # ---- A rearranges Bank; Money follows without Sync Now.
            arranged = chrome(a, COMMON + A_REARRANGE)
            plain = [row.replace(" (other container)", "") for row in arranged or []]
            followed = wait_for(lambda: (lambda sb2: sb2 if sb2["containers"]["Money"] == plain else None)(chrome(b, COMMON + STATE)), 30, 1.5)
            check(followed is not None, f"Money follows A's moves in Bank, pushed:\n    A {arranged}\n    B {chrome(b, COMMON + STATE)['containers']['Money']}")
            check("·Statements https://example.org/bank-home" in plain and plain[-1] == "· https://example.org/bank-feb"
                  and "▸Statements/Old" in plain, f"A's moves are as made: {plain}")
            time.sleep(6)
            before = relay_rows(base)
            time.sleep(15)
            check(relay_rows(base)[0] == before[0], "quiet again after a change")

            # ---- B closes a tab in Money: it leaves A's Bank, and stays gone.
            closed = chrome(b, COMMON + B_CLOSE)
            if isinstance(closed, dict) and "error" in closed:
                raise RuntimeError(closed)
            gone = wait_for(lambda: (lambda s: s if not any("bank-jan" in row for row in s["containers"]["Bank"] or []) else None)(chrome(a, COMMON + STATE)), 30, 1.5)
            check(gone is not None, "B's closed tab leaves A's Bank")
            time.sleep(8)
            check(not any("bank-jan" in row for row in chrome(b, COMMON + STATE)["containers"]["Money"] or []), "and doesn't come back to Money")

            # ---- Real time: a container's tab arrives at once; the main Space's never.
            url = "https://example.org/fast-bank"
            at = chrome(a, COMMON + A_BANK_NOW, {"url": url})
            seen = chrome(b, COMMON + B_SEES, {"url": url, "container": "Money"})
            took = (seen - at) / 1000 if seen else None
            print(f"  a tab in a linked container reached B in {took} s")
            check(took is not None and took < 1.5, f"a tab in a linked container reaches B within 1.5 s: {took}")
            chrome(a, COMMON + A_PIN_NOW, {"url": "https://example.org/main-now", "essential": "https://example.org/main-essential", "folder": "Main Now"})
            time.sleep(4)
            sb = chrome(b, COMMON + STATE)
            check("https://example.org/main-now" not in sb["main"] and "https://example.org/main-essential" not in sb["main"] and "Main Now" not in sb["folders"]
                  and not chrome(b, COMMON + "return hasTab('https://example.org/main-now') || hasTab('https://example.org/main-essential');"),
                  f"a tab, Essential and folder made in A's main Space never reach B: {sb['main']} {sb['folders']}")
            before_b = chrome(b, COMMON + STATE)["containers"]["Money"]
            browsed = chrome(a, COMMON + A_BROWSE_PINNED, {"url": "https://example.org/bank-home", "container": "Bank"})
            if "error" in browsed:
                raise RuntimeError(browsed)
            check(browsed["now"] == "about:robots" and browsed["pinnedTo"] == "https://example.org/bank-home", f"A browsed inside Bank's tab: {browsed}")
            check(not any("about:robots" in row for row in browsed["tree"] or []) and "https://example.org/bank-home" in (browsed["tree"] or []),
                  f"browsing inside a container's tab leaves Bank as it was: {browsed['tree']}")
            check(chrome(b, COMMON + STATE)["containers"]["Money"] == before_b, "and nothing changes in Money")
            # The same in a tab sync made in Money (it came unloaded, with no history of its own).
            before_a = chrome(a, COMMON + STATE)["containers"]["Bank"]
            browsed = chrome(b, COMMON + A_BROWSE_PINNED, {"url": url, "container": "Money"})
            if "error" in browsed:
                raise RuntimeError(browsed)
            check(browsed["pinnedTo"] == url and not any("about:robots" in row for row in browsed["tree"] or []),
                  f"a tab sync made stays pinned to its page while you browse in it: {browsed}")
            check(chrome(a, COMMON + STATE)["containers"]["Bank"] == before_a, "and nothing changes in Bank")

            # ---- Real time: notes, and an edit in an editor you're typing in.
            check(chrome(a, COMMON + NOTES_ON) and chrome(b, COMMON + NOTES_ON), "the Notebook switch turns notes on on both Macs")
            noted = chrome(a, COMMON + A_NOTE)
            if "error" in noted:
                raise RuntimeError(noted)
            seen = chrome(b, COMMON + B_NOTE_SEES, {"id": noted["id"], "has": ["From A."]})
            took = (seen["at"] - noted["at"]) / 1000 if seen else None
            print(f"  a new note reached B in {took} s")
            check(took is not None and took < 1.5, f"a note made on A reaches B within 1.5 s: {took}")
            at = chrome(a, COMMON + A_NOTE_EDIT, {"id": noted["id"], "edits": [{"setMarkdown": {"_0": "# Live\n\nFrom A. And more.\n"}}]})
            seen = chrome(b, COMMON + B_NOTE_SEES, {"id": noted["id"], "has": ["And more."]})
            took = (seen["at"] - at) / 1000 if seen else None
            print(f"  an edit reached B in {took} s")
            check(took is not None and took < 1.5, f"an edit reaches B within 1.5 s: {took}")
            at = chrome(a, COMMON + A_NOTE_EDIT, {"id": noted["id"], "edits": [{"setTitle": {"_0": "Renamed on A"}}]})
            seen = chrome(b, COMMON + B_NOTE_SEES, {"id": noted["id"], "title": "Renamed on A"})
            took = (seen["at"] - at) / 1000 if seen else None
            print(f"  a new name reached B in {took} s")
            check(took is not None and took < 1.5, f"a note's new name reaches B within 1.5 s: {took}")

            a.send("Marionette:SetContext", {"value": "content"})
            a.send("WebDriver:Navigate", {"url": f"about:lima?note={noted['id']}"})
            a.send("Marionette:SetContext", {"value": "chrome"})
            # You type in the tab in front.
            check(chrome(a, FRONT), "A shows the note")
            typed = content(a, A_TYPE)
            check(isinstance(typed, dict) and typed.get("focused") and typed.get("visibility") == "visible", f"A is typing in the note, in front: {typed}")
            at = chrome(a, NOW)
            seen = chrome(b, COMMON + B_NOTE_SEES, {"id": noted["id"], "has": ["typed on A"]})
            took = (seen["at"] - at) / 1000 if seen else None
            print(f"  typing in A's editor reached B in {took} s ({typed})")
            check(took is not None and took < 2.0, f"typing in an editor reaches B within 2 s: {took}")
            prepended = chrome(b, COMMON + B_PREPEND, {"id": noted["id"]})
            check("typed on A" in prepended["had"], f"B had A's typing before its own edit: {prepended['had']!r}")
            at = prepended["at"]
            shown = content(a, A_EDITOR_SHOWS, {"text": "Written on B first."})
            took = (shown["at"] - at) / 1000
            print(f"  B's edit showed in A's open editor in {took} s")
            check("Written on B first." in shown["text"] and "typed on A" in shown["text"],
                  f"B's edit shows in the editor A is typing in, with A's words kept: {shown}")
            check(took < 2.0, f"within 2 s: {took}")
            merged = chrome(b, COMMON + B_NOTE_SEES, {"id": noted["id"], "has": ["typed on A", "Written on B first."]})
            check(merged is not None, "and B ends with both")

            # ---- The relay goes away and comes back: what A did meanwhile reaches B,
            # with nothing else changing to carry it.
            relay.terminate()
            relay.wait(10)
            chrome(a, COMMON + A_BANK_NOW, {"url": "https://example.org/while-away"})
            time.sleep(4)
            relay = relay_again(base, harness.RELAY_URL)
            back = time.time()
            seen = chrome(b, COMMON + B_SEES, {"url": "https://example.org/while-away"})
            took = (seen / 1000 - back) if seen else None
            print(f"  a tab added to Bank while the relay was away reached B {took} s after it came back")
            check(took is not None and took < 10, f"a change made while the relay was away reaches B once it's back: {took}")

            # ---- B turns sync off in Settings.
            b.send("Marionette:SetContext", {"value": "content"})
            b.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=sync"})
            b.send("Marionette:SetContext", {"value": "chrome"})
            off = content(b, TURN_OFF)
            check(isinstance(off, dict) and off.get("turnOffHidden") and off.get("pairVisible"), f"Settings shows sync off and Turn On again: {off}")
            check("stay as they are" in (off or {}).get("warning", ""), f"Turn Off says what stays: {off}")
            state_b = chrome(b, COMMON + STATE)
            check(state_b["status"]["paired"] is False, f"B is unpaired: {state_b['status']}")
            check(any("bank-feb" in row for row in state_b["containers"]["Money"] or []) and "https://example.org/from-b" in state_b["main"],
                  "B's tabs and folders stay as they were")
            check(relay_rows(base)[1] == 1, f"B's logs left the relay: {relay_rows(base)}")
            left = chrome(a, COMMON + A_AFTER_OFF)
            check(left["macs"] == 1, f"A's map no longer shows B: {left}")
            time.sleep(5)
            check(not any("after-b-left" in row for row in chrome(b, COMMON + STATE)["containers"]["Money"] or []), "nothing reaches B once it's off")

            # ---- B joins again.
            again = chrome(b, COMMON + B_REJOIN, {"code": made["code"], "a": made["mac"]})
            check(again["status"]["paired"] and any("after-b-left" in row for row in again["money"] or []), f"B joins again, links Money and catches up: {again}")
        finally:
            for lima in (a, b):
                if lima is not None and getattr(lima, "process", None) is not None:
                    try:
                        lima.quit()
                    except Exception:
                        lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync live:\n  " + "\n  ".join(problems))
    print("sync live: two Macs at once kept a linked container's folders, nesting, order and closed folders, followed moves and removals "
          "pushed, went quiet, kept each main Space (pinned tabs, folders, Essentials) on its own Mac, left out the AI workspace's folder and "
          "hidden Spaces, synced container tabs and notes within a second and a half (browsing inside a tab changed nothing), merged an edit "
          "into an open editor, and Turn Off stopped it")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
