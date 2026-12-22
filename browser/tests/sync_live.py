#!/usr/bin/env python3
"""Two Macs syncing at once, in packaged Lima: structure, quiet, removals, Turn Off.

Two profiles and runtimes run side by side, syncing through Lima's relay
(services/sync-relay/relay.py on a free local port), each hearing the
other's changes pushed, as two real Macs do:

  1. Mac A has a sidebar with structure: Work ▸ Clients (closed) with tabs
     in each, in an order, pinned tabs around them, and a container Bank
     with a folder Statements inside it. It also has what must never sync:
     a folder that a Lima 5 AI workspace became, and a hidden Space with a
     pinned tab. Mac B has its own pinned tab and a container Money.
  2. They pair. B's sidebar becomes A's tree exactly (folders inside
     folders, which tab is in which, the order, Clients closed) plus B's
     own tab, and A gets B's; neither has the AI workspace's folder or the
     hidden Space's tab. B links Money to A's Bank in the map: Money takes
     Bank's folders and tabs, in order.
  3. Quiet: once settled, neither Mac writes to the relay for 20 seconds
     (the two used to answer each other for ever).
  4. A reorders and moves tabs between folders; B follows, pushed, without
     a Sync Now, and both go quiet again. B closes a pinned tab: it's
     unpinned on A and doesn't come back.
  5. Real time: a tab A pins, and one A adds to Bank, show on B within a
     second and a half. Browsing inside a pinned tab on A changes nothing
     on B (a pinned tab syncs by the page it's pinned to). A note made on
     A, an edit to it and a new name reach B as quickly, and an edit made
     on B shows in A's editor while you're typing there, merged with what
     you typed.
  6. B turns sync off in Settings → Sync: its logs leave the relay, A's
     map no longer shows it, and a tab A pins next doesn't reach B. B
     joins again with A's code and gets it.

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
/** The sidebar's tree as it travels, and each linked container's. */
const tree = () => LimaSync.collect.sidebar(win)[0]?.v.items ?? [];
const shape = items => items.map(item => `${item.folder ? "▸" : "·"}${(item.path ?? []).join("/")}${item.folder ? "" : " " + item.url}${item.collapsed ? " (closed)" : ""}`);
const containerFolder = name => groups().find(group => group.label === name && LimaContainers.isContainer(group)) ?? null;
function containerShape(name) {
  const folder = containerFolder(name);
  if (!folder) return null;
  const out = [];
  const walk = (home, path) => {
    for (const node of home.children) {
      if (node.isZenFolder) { out.push(`▸${[...path, node.label].join("/")}`); walk(node.groupContainer ?? node, [...path, node.label]); }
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
const first = pin("https://example.org/top-1", "Top 1");
work.addTabs([pin("https://example.org/work-mail", "Mail")]);
clients.addTabs([pin("https://example.org/client-acme", "Acme"), pin("https://example.org/client-zed", "Zed")]);
work.addTabs([pin("https://example.org/work-docs", "Docs")]);
clients.collapsed = true;
pin("https://example.org/top-2", "Top 2");
// What never syncs: a folder a Lima 5 AI workspace became, and a hidden Space.
const ai = folderIn("Launch research");
ai.addTabs([pin("https://example.org/ai-workspace-tab", "AI workspace tab")]);
Services.prefs.setStringPref("lima.migration.workspaceFolderMap", JSON.stringify({ "ws-1": { folder: ai.id } }));
const home = main();
const hidden = await win.gZenWorkspaces.createAndSaveWorkspace("Old Workspace", undefined, true);
// The hardest case: a tab Zen tagged with the hidden Space, sitting in this sidebar.
pin("https://example.org/hidden-space-tab", "Hidden").setAttribute("zen-workspace-id", hidden.uuid);
if (main() !== home) await LimaZen.changeSpace(win, home);
// A container with a folder inside it.
LimaContainers.create(win, { label: "Bank", rename: false });
const bank = await until(() => containerFolder("Bank"), 5000);
const bankId = LimaContainers.containerOfFolder(bank);
const statements = win.gZenFolders.createFolder([], { label: "Statements", workspaceId: main() });
putAt(win, statements, { parent: bank.id, space: main(), pinned: true, before: [], after: [] });
statements.addTabs([lazyTab("https://example.org/bank-jan", "Jan", bankId), lazyTab("https://example.org/bank-feb", "Feb", bankId)]);
bank.addTabs([lazyTab("https://example.org/bank-home", "Bank home", bankId)]);
const { code } = await call("sync.pair", {});
await LimaSync.syncNow(win);
const status = await call("sync.status");
const hiddenTab = [...win.gBrowser.tabs].find(tab => tabURL(tab) === "https://example.org/hidden-space-tab");
return { code, mac: status.mac, tree: shape(tree()), bank: containerShape("Bank"), hiddenMade: !!hidden?.uuid, home, active: main(),
  hiddenSpace: !!hiddenTab && hiddenTab.getAttribute("zen-workspace-id") !== home,
closed: !!named("Clients")?.collapsed };
"""

MAC_B_JOIN = r"""
pin("https://example.org/from-b", "From B");
LimaContainers.create(win, { label: "Money", rename: false });
await until(() => containerFolder("Money"), 5000);
await call("sync.pair", { code: args.code });
await LimaSync.syncNow(win);
await until(() => tree().some(item => item.url === "https://example.org/client-zed"), 20000);
const status = await call("sync.status");
// Link Money here to A's Bank, the one kind of link there is.
const map = await LimaSync.currentMap(win);
const money = [...map.nodes.values()].find(node => node.mac === status.mac && node.name === "Money");
const bank = [...map.nodes.values()].find(node => node.mac === args.a && node.name === "Bank");
const types = [...new Set([...map.nodes.values()].map(node => node.type))];
await LimaSync.connect(win, money.id, bank.id);
return { mac: status.mac, types, linked: !!(money && bank) };
"""

STATE = r"""
await wait(args.settle ?? 0);
return { tree: shape(tree()), raw: tree(), containers: { Bank: containerShape("Bank"), Money: containerShape("Money") },
  ai: hasTab("https://example.org/ai-workspace-tab"), hidden: hasTab("https://example.org/hidden-space-tab"),
  aiFolder: !!named("Launch research"), status: await call("sync.status", { quick: true }) };
"""

A_REARRANGE = r"""
// Docs moves to the top of Work, Top 2 goes into Clients, and Top 1 moves to the end.
const work = named("Work"), clients = named("Clients");
const docs = [...win.gBrowser.tabs].find(tab => tabURL(tab) === "https://example.org/work-docs");
const top2 = [...win.gBrowser.tabs].find(tab => tabURL(tab) === "https://example.org/top-2");
const top1 = [...win.gBrowser.tabs].find(tab => tabURL(tab) === "https://example.org/top-1");
const { rowKey } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const firstInWork = [...(work.groupContainer ?? work).children].find(node => node.localName === "tab" || node.isZenFolder);
putAt(win, docs, { parent: work.id, space: main(), pinned: true, before: [rowKey(firstInWork)], after: [] });
clients.addTabs([top2]);
putAt(win, top1, { parent: null, space: main(), pinned: true, before: [], after: [] });
clients.collapsed = false;
LimaSync.publishSoon();
return shape(tree());
"""

B_CLOSE = r"""
const tab = [...win.gBrowser.tabs].find(candidate => tabURL(candidate) === "https://example.org/client-acme");
if (!tab) return { error: "no Acme tab on B" };
win.gBrowser.unpinTab(tab);
win.gBrowser.removeTab(tab, { animate: false });
LimaSync.publishSoon();
return shape(tree());
"""

# ---- Real time

A_PIN_NOW = r"""
const at = Date.now();
pin(args.url, "Fast");
return at;
"""

A_BANK_NOW = r"""
const bank = containerFolder("Bank");
const at = Date.now();
bank.addTabs([lazyTab(args.url, "Fast bank", LimaContainers.containerOfFolder(bank))]);
return at;
"""

B_SEES = r"""
const seen = () => args.container ? (containerShape(args.container) ?? []).some(row => row.endsWith(" " + args.url)) : tree().some(item => item.url === args.url);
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
return { pinnedTo, now: tab.linkedBrowser.currentURI?.spec, tree: shape(tree()) };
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
pin("https://example.org/after-b-left", "After B left");
LimaSync.publishSoon();
await wait(4500);
const { macs } = await LimaSync.mapState(win);
return { macs: macs.length, sent: true };
"""

B_REJOIN = r"""
await call("sync.pair", { code: args.code });
await LimaSync.syncNow(win);
await until(() => tree().some(item => item.url === "https://example.org/after-b-left"), 20000);
return { tree: shape(tree()), status: await call("sync.status") };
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
            check(made["hiddenSpace"] and made["closed"], f"the hidden Space's tab is in it, and Clients is closed: {made}")
            check(not any("ai-workspace" in row or "hidden-space" in row or "Launch research" in row for row in made["tree"]),
                  f"A's tree leaves out the AI workspace's folder and the hidden Space: {made['tree']}")
            joined = chrome(b, COMMON + MAC_B_JOIN, {"code": made["code"], "a": made["mac"]})
            if not joined or "error" in joined:
                raise RuntimeError(f"Mac B join: {joined}")
            check(joined["types"] == ["container"], f"the map has only containers: {joined['types']}")

            # ---- Structure: both sidebars and the linked containers match.
            def matched():
                sa, sb = chrome(a, COMMON + STATE), chrome(b, COMMON + STATE)
                ok = sa["tree"] == sb["tree"] and any("from-b" in row for row in sa["tree"]) and sb["containers"]["Money"] == [
                    row.replace(" (other container)", "") for row in (sa["containers"]["Bank"] or [])]
                return (sa, sb) if ok else None
            pair = wait_for(matched, 40, 2)
            sa, sb = pair or (chrome(a, COMMON + STATE), chrome(b, COMMON + STATE))
            check(pair is not None, f"the two sidebars and linked containers match:\n    A {sa['tree']}\n    B {sb['tree']}\n"
                  f"    Bank {sa['containers']['Bank']}\n    Money {sb['containers']['Money']}")
            rows = sb["tree"]
            needed = ["▸Work", "·Work https://example.org/work-mail", "▸Work/Clients (closed)", "·Work/Clients https://example.org/client-acme",
                      "·Work/Clients https://example.org/client-zed", "·Work https://example.org/work-docs"]
            # The order itself is checked above: B's tree is A's, row for row.
            check(all(row in rows for row in needed), f"B has A's folders inside folders, which tab is in which, and the closed folder:\n    {rows}")
            check(sb["containers"]["Money"] == ["▸Statements", "·Statements https://example.org/bank-jan", "·Statements https://example.org/bank-feb",
                                                "· https://example.org/bank-home"],
                  f"Money has Bank's folder and tabs in order, in Money: {sb['containers']['Money']}")
            check(not sb["ai"] and not sb["aiFolder"], "the folder an AI workspace became never syncs")
            check(not sb["hidden"], "a hidden Space's tabs never sync")

            # ---- Quiet: nothing more goes to the relay.
            time.sleep(6)
            before = relay_rows(base)
            time.sleep(20)
            after = relay_rows(base)
            check(after[0] == before[0], f"settled Macs stay quiet: {before[0]} → {after[0]} writes in 20 s")

            # ---- A rearranges; B follows without Sync Now.
            arranged = chrome(a, COMMON + A_REARRANGE)
            followed = wait_for(lambda: (lambda sb2: sb2 if [r for r in sb2["tree"] if "from-b" not in r] == [r for r in arranged if "from-b" not in r] else None)(
                chrome(b, COMMON + STATE)), 30, 1.5)
            check(followed is not None, f"B follows A's moves, pushed:\n    A {arranged}\n    B {chrome(b, COMMON + STATE)['tree']}")
            time.sleep(6)
            before = relay_rows(base)
            time.sleep(15)
            check(relay_rows(base)[0] == before[0], "quiet again after a change")

            # ---- B closes a tab: A unpins it, and it stays gone.
            closed = chrome(b, COMMON + B_CLOSE)
            if isinstance(closed, dict) and "error" in closed:
                raise RuntimeError(closed)
            gone = wait_for(lambda: (lambda s: s if not any("client-acme" in row for row in s["tree"]) else None)(chrome(a, COMMON + STATE)), 30, 1.5)
            check(gone is not None, "B's closed tab leaves A's tree")
            time.sleep(8)
            check(not any("client-acme" in row for row in chrome(b, COMMON + STATE)["tree"]), "and doesn't come back to B")

            # ---- Real time: tabs.
            for name, script, extra in (("a pinned tab", A_PIN_NOW, {}), ("a tab in a linked container", A_BANK_NOW, {"container": "Money"})):
                url = f"https://example.org/fast-{len(name)}"
                at = chrome(a, COMMON + script, {"url": url})
                seen = chrome(b, COMMON + B_SEES, {"url": url, **extra})
                took = (seen - at) / 1000 if seen else None
                print(f"  {name} reached B in {took} s")
                check(took is not None and took < 1.5, f"{name} reaches B within 1.5 s: {took}")
            before_b = chrome(b, COMMON + STATE)["tree"]
            browsed = chrome(a, COMMON + A_BROWSE_PINNED, {"url": "https://example.org/top-1"})
            if "error" in browsed:
                raise RuntimeError(browsed)
            check(browsed["now"] == "about:robots" and browsed["pinnedTo"] == "https://example.org/top-1", f"A browsed inside its pinned tab: {browsed}")
            check(not any("about:robots" in row for row in browsed["tree"]) and any("top-1" in row for row in browsed["tree"]),
                  f"browsing inside a pinned tab leaves the tree as it was: {browsed['tree']}")
            check(chrome(b, COMMON + STATE)["tree"] == before_b, "and nothing changes on B")
            # The same in a tab sync pinned on B (it came unloaded, with no history of its own).
            before_a = chrome(a, COMMON + STATE)["tree"]
            browsed = chrome(b, COMMON + A_BROWSE_PINNED, {"url": "https://example.org/fast-12"})
            if "error" in browsed:
                raise RuntimeError(browsed)
            check(browsed["pinnedTo"] == "https://example.org/fast-12" and not any("about:robots" in row for row in browsed["tree"]),
                  f"a tab sync pinned stays pinned to its page while you browse in it: {browsed}")
            check(chrome(a, COMMON + STATE)["tree"] == before_a, "and nothing changes on A")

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
            chrome(a, COMMON + A_PIN_NOW, {"url": "https://example.org/while-away"})
            time.sleep(4)
            relay = relay_again(base, harness.RELAY_URL)
            back = time.time()
            seen = chrome(b, COMMON + B_SEES, {"url": "https://example.org/while-away"})
            took = (seen / 1000 - back) if seen else None
            print(f"  a tab pinned while the relay was away reached B {took} s after it came back")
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
            check(any("client-zed" in row for row in state_b["tree"]), "B's tabs and folders stay as they were")
            check(relay_rows(base)[1] == 1, f"B's logs left the relay: {relay_rows(base)}")
            left = chrome(a, COMMON + A_AFTER_OFF)
            check(left["macs"] == 1, f"A's map no longer shows B: {left}")
            time.sleep(5)
            check(not any("after-b-left" in row for row in chrome(b, COMMON + STATE)["tree"]), "nothing reaches B once it's off")

            # ---- B joins again.
            again = chrome(b, COMMON + B_REJOIN, {"code": made["code"]})
            check(again["status"]["paired"] and any("after-b-left" in row for row in again["tree"]), f"B joins again and catches up: {again}")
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
    print("sync live: two Macs at once kept the sidebar's and a linked container's folders, nesting, order and closed folders, "
          "followed moves and removals pushed, went quiet, left out the AI workspace's folder and hidden Spaces, synced tabs and notes "
          "within a second and a half (browsing inside a pinned tab changed nothing), merged an edit into an open editor, and Turn Off stopped it")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
