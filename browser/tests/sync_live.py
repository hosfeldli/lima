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
     A's Bank stops keeping it (it's a temporary tab there) and it
     doesn't come back.
  5. Real time: a tab A adds to Bank shows in Money within a second and a
     half; a tab A pins in its main Space never reaches B. Browsing inside
     a container's tab changes nothing on either Mac (a pinned tab syncs by
     the page it's pinned to). A note made on
     A, an edit to it and a new name reach B as quickly, and an edit made
     on B shows in A's editor while you're typing there, merged with what
     you typed.
  6. Tabs in use: a page A has in front shows on B as in use within half a
     second. Opened on B it's view only: the page stays sharp, a bar says "In
     use on <A>", and it follows A live: what A typed (never its password
     or card number) and where A scrolls reach B's page within a few
     hundred milliseconds, while B can still scroll it. The first click on
     B (on a link) takes it over without following the link: B's page goes
     live as it is, with A's typing; A's copy turns view only, "Taken over
     by <B>", and follows B's typing and scrolling. A's first click takes
     it back, without reaching its page either; the bar's buttons do the
     same. A page in a call on B is refused, the bar says so, and a click
     in the page tries again; a Mac that doesn't answer is said plainly.
     Before and after numbers print (`--tabs` runs only this part).
  7. Cookbook timers: a recipe A saves reaches B; a timer A starts shows
     running in B's Cook along within two seconds, B pauses it there and A
     has it paused, A resets it and it leaves B. A short timer rings (a
     toast) on both; one reset on B before it ends rings on neither. A
     recipe note's timer stays on A (`--timers` runs only this part).
  8. Sign-ins and passwords, both off by default: a sign-in and a login in
     A's Bank send nothing until each Mac turns its switch on, which takes
     the unlock card (`--sign-ins` runs only this part). Then they arrive in
     Money and nowhere else on B: not its main Space, not another container.
     A cookie keeps its attributes, a page open behind on B shows the
     sign-in by itself while one with typed text is left alone, signing out
     on A signs out on B, a changed and a removed password follow, a site
     Lima forgets, a private window and A's other containers never share, and
     the two go quiet. With the switch off on B, or the containers unlinked,
     nothing more comes and nothing on B goes. No value is ever printed.
  9. B turns sync off in Settings → Sync: its logs leave the relay, A's
     map no longer shows it, and a tab A adds to Bank next doesn't reach B.
     B joins again with A's code, links Money again and gets it.

    python3 browser/tests/sync_live.py build/Lima.app [--tabs | --timers | --sign-ins]
"""
import functools
import http.server
import json
import sqlite3
import sys
import tempfile
import threading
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
/** A container's rows: ▸ a folder, · a tab it keeps, ~ a temporary one (never sent). */
function containerShape(name) {
  const folder = containerFolder(name);
  if (!folder) return null;
  const out = [];
  const walk = (home, path) => {
    for (const node of home.children) {
      if (node.isZenFolder) { out.push(`▸${[...path, node.label].join("/")}${node.collapsed ? " (closed)" : ""}`); walk(node.groupContainer ?? node, [...path, node.label]); }
      else if (node.localName === "tab" && !node.hasAttribute("zen-empty-tab")) out.push(`${node.hasAttribute("lima-container-temp") ? "~" : "·"}${path.join("/")} ${tabURL(node)}${node.userContextId === LimaContainers.containerOfFolder(folder) ? "" : " (other container)"}`);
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

B_LINK = r"""
const status = await call("sync.status"), map = await LimaSync.currentMap(win);
const money = [...map.nodes.values()].find(node => node.mac === status.mac && node.name === "Money");
const bank = [...map.nodes.values()].find(node => node.mac === args.a && node.name === "Bank");
await LimaSync.connect(win, money.id, bank.id);
return true;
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


# ---- Tabs in use on your other Macs: view only, Take Over, Take Back, refusals

PLAN_PAGE = ("<!doctype html><title>Plan</title><body style='font: 16px sans-serif; margin: 40px'>"
             "<h1>Quarterly plan</h1><p><a id=link href='/elsewhere.html'>A link that goes elsewhere</a></p>"
             "<form id=form action='/sent.html'><input id=field name=q size=40> <button id=send>Send</button>"
             "<input id=secret type=password name=pw> <input id=card name=cardnumber autocomplete=cc-number></form>"
             + "".join(f"<p>Paragraph {n}: the plan in some detail, so the page scrolls. " + "Every line runs right across the page to its edges. " * 4 + "</p>"
                    for n in range(120)) + "</body>")


BOARD_PAGE = ("<!doctype html><title>Board</title><body style='font: 16px sans-serif; margin: 40px'><h1>Board</h1><p><button id=add>Add a card</button> "
              "<button id=menu onclick='more.hidden = !more.hidden'>More</button> <span id=more hidden>Only here</span></p><input id=field><ul id=cards>CARDS</ul>"
              "<script>add.onclick = async () => { cards.innerHTML = await (await fetch('/add')).text(); };</script></body>")

def serve_pages(root):
    """Plain local pages for the tabs-in-use checks."""
    root.mkdir(exist_ok=True)
    for name, body in {"plan.html": PLAN_PAGE, "call.html": "<title>Call</title><h1>Call</h1>", "ghost.html": "<title>Ghost</title><h1>Ghost</h1>",
                       "elsewhere.html": "<title>Elsewhere</title>elsewhere", "sent.html": "<title>Sent</title>sent"}.items():
        (root / name).write_text(body)
    added = []

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

        # A list kept on the server, as a real site's is: Add a card changes it.
        def do_GET(self):
            if self.path not in ("/board.html", "/add"):
                return super().do_GET()
            if self.path == "/add":
                added.append(f"Card {len(added) + 1}")
            cards = "".join(f"<li>{card}</li>" for card in added)
            body = (cards if self.path == "/add" else BOARD_PAGE.replace("CARDS", cards)).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    handler = functools.partial(Quiet, directory=str(root))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


HANDOFF = r"""
const { LimaTabHandoff } = ChromeUtils.importESModule("resource://lima/LimaTabHandoff.sys.mjs");
const live = () => LimaTabHandoff.debug().live;
const tabAt = url => [...win.gBrowser.tabs].find(tab => tabURL(tab) === url);
const viewOf = url => live().views.find(view => view.url === url) ?? null;
const bar = () => win.gBrowser.selectedBrowser.parentNode.querySelector(".lima-viewonly-bar");
"""

LIVE_OPEN = HANDOFF + r"""
const tab = win.gBrowser.addTrustedTab(args.url, { inBackground: !args.front });
if (args.front) win.gBrowser.selectedTab = tab;
await until(() => tab.linkedBrowser.currentURI?.spec === args.url && !tab.hasAttribute("busy"), 10000);
if (args.call) tab.setAttribute("sharing", "camera");
return true;
"""

LIVE_AWAY = HANDOFF + r"""
const tab = tabAt("about:blank") ?? win.gBrowser.addTrustedTab("about:blank", {});
win.gBrowser.selectedTab = tab;
return true;
"""

LIVE_SELECT = HANDOFF + r"""
const at = Date.now();
win.gBrowser.selectedTab = tabAt(args.url);
return at;
"""

LIVE_MARKED = HANDOFF + r"""
const tab = tabAt(args.url);
await until(() => tab.hasAttribute("lima-elsewhere"), 15000);
return tab.hasAttribute("lima-elsewhere") ? { at: Date.now(), name: tab.getAttribute("lima-elsewhere") } : null;
"""

LIVE_VIEW = HANDOFF + r"""
const want = args.phase;
await until(() => { const view = viewOf(args.url); return want === "none" ? !view : view?.phase === want && (!args.title || view.title.includes(args.title)); }, args.ms ?? 12000);
const view = viewOf(args.url);
const node = bar();
const edge = win.gBrowser.selectedBrowser.parentNode.querySelector(".lima-viewonly-edge");
const blurred = [edge, ...edge?.querySelectorAll("*") ?? [], node, win.gBrowser.selectedBrowser].filter(Boolean).some(part => { const style = win.getComputedStyle(part); return /blur/.test(`${style.backdropFilter} ${style.filter}`); });
return { at: Date.now(), view, edge: !!edge, blurred, edgePointer: edge ? win.getComputedStyle(edge).pointerEvents : null,
  // From the top of the page's stack; the page itself starts below the bar.
  barTop: node ? Math.round(node.getBoundingClientRect().top - win.gBrowser.selectedBrowser.parentNode.getBoundingClientRect().top) : null,
  pageClear: node ? Math.round(win.gBrowser.selectedBrowser.getBoundingClientRect().top - node.getBoundingClientRect().bottom) : null,
  lock: tabAt(args.url)?.getAttribute("lima-elsewhere") ?? null, actor: live().actor, nudged: live().nudged, log: live().log.slice(-8), timing: live().timing.slice(-3) };
"""

LIVE_CLICK_BAR = HANDOFF + r"""
await until(() => bar()?.querySelector(".lima-viewonly-action:not([hidden])"), 5000);
const at = Date.now();
bar().querySelector(".lima-viewonly-action").click();
return at;
"""

LIVE_GHOST = HANDOFF + r"""
// A Take Over sent to a Mac that never answers (a handle no Mac has); the bar keeps the page's own Mac's name.
const tab = tabAt(args.url);
win.gBrowser.selectedTab = tab;
LimaTabHandoff.takeOver(win, tab, { device: "00000000000000000000", name: "Ghost Mac" }).catch(() => {});
return true;
"""

# What the view-only page shows of the other Mac: its pointer, field and what it's doing.
LIVE_PRESENCE = HANDOFF + r"""
const stack = win.gBrowser.selectedBrowser.parentNode;
const presence = () => stack.querySelector(".lima-viewonly-presence");
const want = args.want;
await until(() => presence()?.hasAttribute(want), 5000);
const node = stack.querySelector(want === "data-field" ? ".lima-viewonly-field" : ".lima-viewonly-pointer");
await new Promise(resolve => win.setTimeout(resolve, 350));
const box = node.getBoundingClientRect(), page = win.gBrowser.selectedBrowser.getBoundingClientRect();
return { shown: presence().hasAttribute(want), x: Math.round(box.x - page.x), y: Math.round(box.y - page.y), width: Math.round(box.width),
  name: stack.querySelector(".lima-viewonly-pointer b").textContent, clicks: win.getComputedStyle(presence()).pointerEvents,
  doing: stack.querySelector(".lima-viewonly-doing").textContent, freshened: live().freshened };
"""

PAGE_STATE = ("return { url: location.href, value: document.getElementById('field')?.value ?? null, y: Math.round(scrollY), focused: document.activeElement?.id ?? null,"
              " secret: document.getElementById('secret')?.value ?? null, card: document.getElementById('card')?.value ?? null };")

# In the page in front: the field changed by script (an input event, as typing
# sends) or the page scrolled, and when; or how long until the page shows it.
PAGE_CHANGE = """
const [kind, value] = arguments;
const at = Date.now();
if (kind === 'type') { const field = document.getElementById('field'); field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); }
else if (kind === 'secret') { for (const id of ['secret', 'card']) { const field = document.getElementById(id); field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); } }
else window.scrollTo(0, value);
return at;
"""
PAGE_UNTIL = """
const [kind, value, ms] = arguments;
const done = arguments[arguments.length - 1];
const end = Date.now() + ms;
const seen = () => kind === 'type' ? document.getElementById('field').value === value : Math.abs(scrollY - value) <= 2;
(function poll() { if (seen()) return done({ at: Date.now() }); if (Date.now() > end) return done(null); setTimeout(poll, 5); })();
"""


def in_page(lima, script, args, wait=False):
    """Runs `script` in the page in front of `lima`'s window."""
    handle = chrome(lima, 'const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");'
                          "return NavigableManager.getIdForBrowser(win.gBrowser.selectedBrowser);")
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:SwitchToWindow", {"handle": handle})
    try:
        return lima.send("WebDriver:ExecuteAsyncScript" if wait else "WebDriver:ExecuteScript", {"script": script, "args": args})["value"]
    finally:
        lima.send("Marionette:SetContext", {"value": "chrome"})


def follow(writer, reader, kind, value):
    """How long `reader`'s view-only page takes to show what `writer` did, in ms."""
    at = in_page(writer, PAGE_CHANGE, [kind, value])
    seen = in_page(reader, PAGE_UNTIL, [kind, value, 5000], wait=True)
    return seen["at"] - at if seen else None


def element(lima, selector):
    return lima.send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]


def page_input(lima, steps):
    """Real input in the page in front, through Marionette's actions: a
    click on `#link`, typing in `#field`, Enter, and a wheel turn."""
    handle = chrome(lima, 'const { NavigableManager } = ChromeUtils.importESModule("chrome://remote/content/shared/NavigableManager.sys.mjs");'
                          "return NavigableManager.getIdForBrowser(win.gBrowser.selectedBrowser);")
    lima.send("Marionette:SetContext", {"value": "content"})
    lima.send("WebDriver:SwitchToWindow", {"handle": handle})
    try:
        for step in steps:
            if step[0] == "click":
                lima.send("WebDriver:ExecuteScript", {"script": "document.querySelector(arguments[0]).scrollIntoView({ block: 'center' });", "args": [step[1]]})
                origin = element(lima, step[1])
                lima.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
                    {"type": "pointerMove", "origin": origin, "x": 0, "y": 0}, {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
            elif step[0] == "type":
                lima.send("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "keys", "actions":
                    [item for char in step[1] for item in ({"type": "keyDown", "value": char}, {"type": "keyUp", "value": char})]}]})
            elif step[0] == "wheel":
                lima.send("WebDriver:PerformActions", {"actions": [{"type": "wheel", "id": "wheel", "actions": [
                    {"type": "scroll", "x": 200, "y": 300, "deltaX": 0, "deltaY": step[1], "origin": "viewport"}]}]})
            lima.send("WebDriver:ReleaseActions", {})
            time.sleep(.3)
        time.sleep(.6)
        return lima.send("WebDriver:ExecuteScript", {"script": PAGE_STATE, "args": []})["value"]
    finally:
        lima.send("Marionette:SetContext", {"value": "chrome"})


def tabs_in_use(a, b, check, pages, shots=None):
    """Tabs in use on another Mac: marks, view only, Take Over and Take Back,
    a refusal and no answer. Returns the timings measured."""
    plan, call = f"{pages}/plan.html", f"{pages}/call.html"
    timings = {"mark": [], "typed": [], "scrolled": [], "takeOver": [], "takeBack": [], "bar": [], "followB": []}
    # B has the plan open behind; A brings it to front, and B marks it.
    chrome(b, COMMON + LIVE_OPEN, {"url": plan})
    chrome(a, COMMON + LIVE_OPEN, {"url": plan})
    time.sleep(2)
    for _ in range(3):
        chrome(a, COMMON + LIVE_AWAY)
        time.sleep(2)
        at = chrome(a, COMMON + LIVE_SELECT, {"url": plan})
        seen = chrome(b, COMMON + LIVE_MARKED, {"url": plan})
        timings["mark"].append(seen["at"] - at if seen else None)
    print(f"  a page A brought to front was marked on B in {timings['mark']} ms")
    check(all(ms is not None and ms < 500 for ms in timings["mark"]), f"a page in front on A shows as in use on B within half a second: {timings['mark']}")
    # A types a draft while it holds the page, and its password and card number.
    typed = page_input(a, [("click", "#field"), ("type", "draft from A")])
    check(typed and typed["value"] == "draft from A", f"A types in its page while it holds it: {typed}")
    in_page(a, PAGE_CHANGE, ["secret", "hunter2-4111"])
    # B opens it: view only, at once, with the bar.
    chrome(b, COMMON + LIVE_SELECT, {"url": plan})
    held = chrome(b, COMMON + LIVE_VIEW, {"url": plan, "phase": "held"})
    view = (held or {}).get("view") or {}
    check(view.get("phase") == "held" and view.get("title", "").startswith("In use on ") and view.get("action") == "Take Over" and view.get("selected")
          and "take over" in view.get("detail", "").lower(), f"B shows the page view only: In use on A, click to take over: {held}")
    check(held and held["edge"] and not held["blurred"] and held["edgePointer"] == "none", f"the page stays sharp, and its frame never takes clicks: {held}")
    check(held and held["barTop"] is not None and 0 <= held["barTop"] < 80, f"the bar is across the top of the page: {held}")
    check(held and held["pageClear"] is not None and held["pageClear"] >= 0, f"the bar covers the page's first lines: {held}")
    if shots:
        shots("held", b)
    # B follows A live: the draft is there, never the password or the card number.
    first = in_page(b, PAGE_UNTIL, ["type", "draft from A", 8000], wait=True)
    seen_b = page_input(b, [])
    check(first and seen_b and seen_b["value"] == "draft from A", f"B's view-only page shows what A typed, live: {seen_b}")
    check(seen_b and not seen_b["secret"] and not seen_b["card"], f"never A's password or card number: {seen_b}")
    sent_fields = {field for entry in chrome(b, COMMON + HANDOFF + "return live().viewLog;") for field in entry["fields"]}
    check("#secret" not in sent_fields and "#card" not in sent_fields and "#field" in sent_fields, f"the password and card fields never travel: {sent_fields}")
    for n in range(3):
        timings["typed"].append(follow(a, b, "type", f"draft from A{'!' * (n + 1)}"))
        timings["scrolled"].append(follow(a, b, "scroll", 600 + 400 * n))
    print(f"  A's typing reached B's view-only page in {timings['typed']} ms; A's scrolling in {timings['scrolled']} ms")
    check(all(ms is not None and ms < 600 for ms in timings["typed"] + timings["scrolled"]), f"B follows A's typing and scrolling within a moment: {timings}")
    ordered = sorted(ms for ms in timings["typed"] + timings["scrolled"] if ms is not None)
    check(ordered and ordered[len(ordered) // 2] < 300, f"half of them within 300 ms: {ordered}")
    scrolled = page_input(b, [("wheel", 900)])
    still = chrome(b, COMMON + LIVE_VIEW, {"url": plan, "phase": "held", "ms": 500})
    check(scrolled and scrolled["y"] > 100 and scrolled["url"] == plan and still and still["view"], f"B can still scroll it, and scrolling doesn't take it over: {scrolled}")
    # The first click takes it over: on the link, which it doesn't follow.
    draft = "draft from A!!!"
    clicked = time.time()
    taken = page_input(b, [("click", "#link")])
    gone = chrome(b, COMMON + LIVE_VIEW, {"url": plan, "phase": "none"})
    given = chrome(a, COMMON + LIVE_VIEW, {"url": plan, "phase": "taken"})
    timings["takeOver"].append(gone["at"] - int(clicked * 1000) if gone and not gone["view"] else None)
    check(gone and not gone["view"] and not gone["lock"], f"the first click takes it over: the bar and the edge go, and B's page is live: {gone}")
    check(taken and taken["url"] == plan, f"the click that took it over never reached the page (no link followed): {taken}")
    check(gone and any(entry.get("kept") for entry in gone["log"]), f"B's page stayed as it was, already where A left off: {gone and gone['log']}")
    gview = (given or {}).get("view") or {}
    check(gview.get("phase") == "taken" and gview.get("title", "").startswith("Taken over by ") and gview.get("action") == "Take Back",
          f"A's copy turns view only: Taken over by B, with Take Back: {given}")
    if shots:
        shots("taken", a)
    live_b = page_input(b, [])
    check(live_b and live_b["value"] == draft and live_b["url"] == plan, f"B keeps A's typing: {live_b}")
    typed_b = page_input(b, [("click", "#field"), ("type", "?")])
    check(typed_b and typed_b["value"] == draft + "?", f"and B can type in it now: {typed_b}")
    # Now A follows B.
    back_live = in_page(a, PAGE_UNTIL, ["type", draft + "?", 8000], wait=True)
    check(back_live is not None, "A's view-only copy follows B's typing")
    timings["followB"].append(follow(b, a, "scroll", 1500))
    check(timings["followB"][-1] is not None, f"and B's scrolling: {timings['followB']}")
    # A's first click takes it back, and doesn't reach A's page either.
    back_at = time.time()
    clicked_a = page_input(a, [("click", "#field")])
    back = chrome(a, COMMON + LIVE_VIEW, {"url": plan, "phase": "none"})
    b_gave = chrome(b, COMMON + LIVE_VIEW, {"url": plan, "phase": "taken"})
    timings["takeBack"].append(back["at"] - int(back_at * 1000) if back and not back["view"] else None)
    check(back and not back["view"] and b_gave and (b_gave["view"] or {}).get("action") == "Take Back",
          f"A's first click takes it back, and B's copy says it was taken: {back} {b_gave}")
    check(clicked_a and clicked_a["url"] == plan and clicked_a["focused"] != "field" and clicked_a["value"] == draft + "?",
          f"the click that took it back never reached A's page, and A keeps B's typing: {clicked_a}")
    # The bar's buttons do the same.
    for side, other, phase in ((b, a, "taken"), (a, b, "taken")):
        at = chrome(side, COMMON + LIVE_CLICK_BAR)
        done = chrome(side, COMMON + LIVE_VIEW, {"url": plan, "phase": "none"})
        turned = chrome(other, COMMON + LIVE_VIEW, {"url": plan, "phase": phase})
        timings["bar"].append(done["at"] - at if done and not done["view"] else None)
        check(done and not done["view"] and turned and turned["view"], f"the bar's button takes it over too: {done} {turned}")
    print(f"  first click to live page on B: {timings['takeOver']} ms; A's click back: {timings['takeBack']} ms; the bar's buttons: {timings['bar']} ms; "
          f"A following B's scroll: {timings['followB']} ms")
    check(all(ms is not None and ms < 1500 for ms in timings["takeOver"] + timings["takeBack"] + timings["bar"]), f"taking over and back finish within 1.5 s: {timings}")
    # What A does there shows on B: its pointer and field, and what the server says after.
    board = f"{pages}/board.html"
    chrome(a, COMMON + LIVE_OPEN, {"url": board, "front": True})
    chrome(b, COMMON + LIVE_OPEN, {"url": board})
    time.sleep(1)
    chrome(b, COMMON + LIVE_SELECT, {"url": board})
    check((chrome(b, COMMON + LIVE_VIEW, {"url": board, "phase": "held"}) or {}).get("view"), "B shows the board view only")
    time.sleep(1)
    page_input(a, [("click", "#field")])
    field = chrome(b, COMMON + LIVE_PRESENCE, {"want": "data-field"})
    pointer = chrome(b, COMMON + LIVE_PRESENCE, {"want": "data-pointer"})
    check("shown" in field and "shown" in pointer, f"B's marks can be read: {field} {pointer}")
    at = in_page(a, "const r = document.getElementById('field').getBoundingClientRect(); return [r.x, r.y, r.width, r.height];", [])
    check(field.get("shown") and abs(field["x"] - at[0]) <= 8 and abs(field["y"] - at[1]) <= 8, f"B marks the field A is in: {field} {at}")
    check(pointer.get("shown") and at[0] <= pointer["x"] <= at[0] + at[2] and at[1] <= pointer["y"] <= at[1] + at[3] and pointer["name"] and pointer["clicks"] == "none",
          f"B shows A's pointer, with its name, where A clicked: {pointer} {at}")
    if shots:
        shots("presence", b)
    page_input(a, [("click", "#menu")])
    time.sleep(2.5)
    calm = chrome(b, COMMON + HANDOFF + "return live().freshened;")
    check(calm == 0, f"a menu opening on A loads nothing again on B: {calm}")
    page_input(a, [("click", "#add")])

    def cards_on(side, count):
        """How many cards its page shows, once it has `count` (the page may load again meanwhile)."""
        end, shown = time.monotonic() + 9, None
        while time.monotonic() < end and (shown or 0) < count:
            try:
                shown = in_page(side, "return document.querySelectorAll('#cards li').length;", [])
            except RuntimeError:
                pass
            time.sleep(0.1)
        return shown

    seen = cards_on(b, 1)
    check(seen == 1, f"a card A added shows on B's page without a click: {seen}")
    page_input(a, [("click", "#add")])
    check(in_page(a, "return document.querySelectorAll('#cards li').length;", []) == 2, "A added a second card")
    time.sleep(7)
    seen = cards_on(b, 2)
    still = chrome(b, COMMON + LIVE_VIEW, {"url": board, "phase": "held", "ms": 500})
    check(seen == 2 and still and still["view"], f"and the next one, B still view only: {seen}")
    # A page in a call on B: B says no, the bar says so, and Try Again asks again.
    chrome(b, COMMON + LIVE_OPEN, {"url": call, "front": True, "call": True})
    chrome(a, COMMON + LIVE_OPEN, {"url": call})
    time.sleep(1)
    chrome(a, COMMON + LIVE_SELECT, {"url": call})
    held = chrome(a, COMMON + LIVE_VIEW, {"url": call, "phase": "held"})
    check(held and held["view"], f"A shows B's call page view only: {held}")
    on_b = chrome(b, COMMON + LIVE_VIEW, {"url": call, "phase": "none", "ms": 500})
    check(on_b and not on_b["view"], f"a tab in a call is never view only on its own Mac: {on_b}")
    chrome(a, COMMON + LIVE_CLICK_BAR)
    refused = chrome(a, COMMON + LIVE_VIEW, {"url": call, "phase": "refused"})
    rview = (refused or {}).get("view") or {}
    check(rview.get("title", "").endswith("kept it") and "call" in rview.get("detail", "") and rview.get("action") == "Try Again",
          f"refused: the bar says the other Mac kept it, why, and offers Try Again: {refused}")
    if shots:
        shots("refused", a)
    asked = len([entry for entry in refused["log"] if entry.get("answer")]) if refused else 0
    page_input(a, [("click", "h1")])
    again = chrome(a, COMMON + LIVE_VIEW, {"url": call, "phase": "refused"})
    answers = [entry for entry in (again or {}).get("log", []) if entry.get("answer")]
    check(again and again["view"] and answers and answers[-1].get("answer") == "takeover-refused" and any(entry.get("activated") for entry in again["log"]),
          f"a click in the page tries again: {again} ({asked})")
    # A Mac that doesn't answer: the bar shows the Take Over under way, then says so.
    chrome(a, COMMON + LIVE_GHOST, {"url": call})
    taking = chrome(a, COMMON + LIVE_VIEW, {"url": call, "phase": "taking", "ms": 2000})
    check(taking and (taking["view"] or {}).get("busy") and taking["view"]["title"].startswith("Taking over from ") and not taking["view"]["action"],
          f"the bar shows a Take Over under way, with no button: {taking}")
    if shots:
        shots("taking", a)
    silent = chrome(a, COMMON + LIVE_VIEW, {"url": call, "phase": "silent", "ms": 15000})
    sview = (silent or {}).get("view") or {}
    check(sview.get("title", "").endswith("didn't answer") and "asleep or offline" in sview.get("detail", "") and sview.get("action") == "Try Again", f"a Mac that doesn't answer is said plainly, with Try Again: {silent}")
    return timings


# ---- Cookbook timers between the two Macs

TIMERS_COMMON = r"""
const { LimaRecipeTimers } = ChromeUtils.importESModule("resource://lima/LimaRecipeTimers.sys.mjs");
const { LimaCookbook } = ChromeUtils.importESModule("resource://lima/LimaCookbook.sys.mjs");
const timerOf = sid => LimaRecipeTimers.list().timers.find(timer => timer.sid === sid) ?? null;
const toasts = () => [...(win.document.getElementById("lima-toasts")?.children ?? [])].map(node => node.textContent);
"""

TIMER_RECIPE = r"""
const { record } = await LimaCookbook.save({ title: "Synced soup", servings: 2, source: { url: "https://recipes.example/synced-soup", site: "recipes.example" },
  ingredients: [{ quantity: 1, unit: "l", name: "stock" }, { quantity: 2, name: "carrots" }],
  steps: [{ text: "Simmer the stock for 20 minutes." }, { text: "Add the carrots and cook for 10 minutes." }, { text: "Rest for 5 minutes." }] });
await LimaSync.syncNow(win);
return record.id;
"""

TIMER_HAS_RECIPE = r"""
await LimaSync.syncNow(win);
return !!(await until(() => LimaCookbook.get(args.id).catch(() => null), 20000));
"""

TIMER_START = r"""
const at = Date.now();
LimaRecipeTimers.start({ id: `cookbook:${args.id}:${args.step}:0`, recipe: `cookbook:${args.id}`, title: "Synced soup", label: args.label,
  step: args.step, minutes: args.minutes, cookbook: args.id });
return at;
"""

TIMER_SEES = r"""
const timer = await until(() => { const found = timerOf(args.sid); return (args.state ? found?.state === args.state : !found) ? (found ?? true) : null; }, args.ms ?? 8000);
return { at: Date.now(), timer, picture: LimaRecipeTimers.syncPicture() };
"""

TIMER_DO = r"""
LimaRecipeTimers[args.op]({ id: args.id });
return Date.now();
"""

TIMER_RINGS = r"""
// Rung here: done, and its toast (one waits for Lima to come forward, so it comes forward).
const timer = await until(() => timerOf(args.sid)?.state === "done" ? timerOf(args.sid) : null, args.ms ?? 10000);
win.dispatchEvent(new win.Event("activate"));
await wait(400);
return { done: !!timer, toasts: toasts() };
"""

TIMER_NOTE = r"""
// A recipe note's timer: no Cookbook id, so it stays here.
LimaRecipeTimers.start({ id: "note-key:0:0", recipe: "note-key", title: "Note soup", label: "Step 1, 3 min", step: 0, minutes: 3, note: "n1" });
await LimaRecipeTimers.syncSettled();
await wait(600);
const picture = LimaRecipeTimers.syncPicture();
LimaRecipeTimers.reset({ id: "note-key:0:0" });
return picture.timers.map(timer => timer.sid);
"""

COOK_ALONG = r"""
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const box = () => document.querySelector(".cookbook-timer");
for (let i = 0; i < 100 && box()?.dataset.state !== args.state; i++) await wait(100);
const button = [...(box()?.querySelectorAll(".cookbook-pill") ?? [])].find(node => node.textContent === args.click);
if (button) button.click();
return { state: box()?.dataset.state ?? null, label: document.querySelector(".cookbook-label")?.textContent ?? null, clicked: !!button, at: Date.now() };
"""


def recipe_timers(a, b, check):
    """A Cookbook timer started, paused and reset on either Mac follows on the other, and rings on both."""
    rid = chrome(a, COMMON + TIMERS_COMMON + TIMER_RECIPE)
    if not isinstance(rid, str):
        raise RuntimeError(f"A saves a recipe: {rid}")
    check(chrome(b, COMMON + TIMERS_COMMON + TIMER_HAS_RECIPE, {"id": rid}), "the recipe A saved reaches B's Cookbook")
    b.send("Marionette:SetContext", {"value": "content"})
    b.send("WebDriver:Navigate", {"url": f"about:lima?view=cookbook&recipe={rid}&cook=1"})
    b.send("Marionette:SetContext", {"value": "chrome"})
    idle = content(b, COOK_ALONG, {"state": "idle"})
    check(idle and idle["state"] == "idle", f"B is cooking along on the recipe, its timer idle: {idle}")

    # A starts the first step's timer: running in B's Cook along within 2 s.
    sid, lid = f"{rid}/0/0", f"cookbook:{rid}:0:0"
    at = chrome(a, COMMON + TIMERS_COMMON + TIMER_START, {"id": rid, "step": 0, "minutes": 20, "label": "Step 1, 20 min"})
    seen = chrome(b, COMMON + TIMERS_COMMON + TIMER_SEES, {"sid": sid, "state": "running"})
    took = (seen["at"] - at) / 1000 if seen and seen["timer"] else None
    print(f"  a timer A started was running on B in {took} s")
    check(took is not None and took < 2, f"a timer started on A runs on B within 2 s: {took} {seen}")
    shown = content(b, COOK_ALONG, {"state": "running", "click": "Pause"})
    check(shown and shown["state"] == "running" and shown["clicked"], f"B's Cook along shows it running, and B pauses it there: {shown}")
    left = (seen or {}).get("timer") or {}
    check(abs((left.get("endsAt") or 0) - (at + 20 * 60000)) < 2000, f"it ends when A's does: {left}")

    # Paused on B: paused on A.
    paused = chrome(a, COMMON + TIMERS_COMMON + TIMER_SEES, {"sid": sid, "state": "paused"})
    took = (paused["at"] - shown["at"]) / 1000 if paused and paused["timer"] else None
    print(f"  B's pause reached A in {took} s")
    check(took is not None and took < 2, f"paused on B, paused on A within 2 s: {took} {paused}")
    check(paused and paused["timer"] and 19 * 60000 < paused["timer"]["remainingMs"] <= 20 * 60000, f"with the time B left: {paused}")

    # Reset on A: gone on B, and B's Cook along is idle again.
    at = chrome(a, COMMON + TIMERS_COMMON + TIMER_DO, {"op": "reset", "id": lid})
    gone = chrome(b, COMMON + TIMERS_COMMON + TIMER_SEES, {"sid": sid, "state": None})
    took = (gone["at"] - at) / 1000 if gone and gone["timer"] else None
    print(f"  A's reset reached B in {took} s")
    check(took is not None and took < 2, f"reset on A, gone on B within 2 s: {took} {gone}")
    check(content(b, COOK_ALONG, {"state": "idle"})["state"] == "idle", "B's Cook along shows it idle again")
    tomb = [timer for timer in (gone or {}).get("picture", {}).get("timers", []) if timer["sid"] == sid]
    check(tomb and tomb[0]["state"] == "reset", f"the reset stays as a tombstone, so no Mac brings it back: {tomb}")

    # A short timer rings on both Macs.
    sid = f"{rid}/2/0"
    chrome(a, COMMON + TIMERS_COMMON + TIMER_START, {"id": rid, "step": 2, "minutes": 3 / 60, "label": "Step 3, rings on both"})
    check(chrome(b, COMMON + TIMERS_COMMON + TIMER_SEES, {"sid": sid, "state": "running"})["timer"], "B has the short timer running")
    for name, lima in (("B", b), ("A", a)):
        rang = chrome(lima, COMMON + TIMERS_COMMON + TIMER_RINGS, {"sid": sid})
        check(rang and rang["done"] and any("Timer done" in text and "rings on both" in text for text in rang["toasts"]),
              f"the timer rings on {name}: {rang}")

    # One reset on B before it ends rings on neither.
    sid, lid = f"{rid}/1/0", f"cookbook:{rid}:1:0"
    chrome(a, COMMON + TIMERS_COMMON + TIMER_START, {"id": rid, "step": 1, "minutes": 4 / 60, "label": "Step 2, reset in time"})
    check(chrome(b, COMMON + TIMERS_COMMON + TIMER_SEES, {"sid": sid, "state": "running"})["timer"], "B has the timer it will reset")
    chrome(b, COMMON + TIMERS_COMMON + TIMER_DO, {"op": "reset", "id": lid})
    check(chrome(a, COMMON + TIMERS_COMMON + TIMER_SEES, {"sid": sid, "state": None})["timer"], "B's reset reaches A")
    time.sleep(5)
    for name, lima in (("A", a), ("B", b)):
        rang = chrome(lima, COMMON + TIMERS_COMMON + TIMER_RINGS, {"sid": sid, "ms": 500})
        check(rang and not rang["done"] and not any("reset in time" in text for text in rang["toasts"]), f"a timer reset on B never rings on {name}: {rang}")

    # A recipe note's timer never leaves A.
    kept = chrome(a, COMMON + TIMERS_COMMON + TIMER_NOTE)
    check(isinstance(kept, list) and not any(entry.startswith("note-key") for entry in kept), f"a recipe note's timer stays on A: {kept}")


def timers_only(app):
    """Only the Cookbook timers part: two Macs pair and go straight to it."""
    harness.APP = app
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lsl-", dir="/tmp") as base:
        base = Path(base)
        relay, harness.RELAY_URL = start_relay(base)
        sync_dir = base / "drive"
        sync_dir.mkdir()
        a = b = None
        try:
            a = start(base / "mac-a", sync_dir)
            b = start(base / "mac-b", sync_dir)
            code = chrome(a, 'const { code } = await call("sync.pair", {}); return code;')
            check(chrome(b, 'await call("sync.pair", { code: args.code }); return (await call("sync.status")).paired;', {"code": code}), "B pairs")
            recipe_timers(a, b, check)
        finally:
            for lima in (a, b):
                if lima is not None and getattr(lima, "process", None) is not None:
                    try:
                        lima.quit()
                    except Exception:
                        lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync live (timers):\n  " + "\n  ".join(problems))
    print("sync live (timers): a Cookbook timer started, paused and reset on either Mac followed on the other within two seconds, "
          "rang on both, a reset in time rang on neither, and a recipe note's timer stayed put")


SHOT_THEME = r"""
win.document.getElementById("lima-search-input")?.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
Services.prefs.setStringPref("lima.theme", args.dark ? "dark" : "light");
await wait(900);
return true;
"""


# ---- Sign-ins and passwords in a linked container (LimaSignInSync)

SHARE = r"""
const { LimaSignInSync } = ChromeUtils.importESModule("resource://lima/LimaSignInSync.sys.mjs");
const { LimaContainerPolicy } = ChromeUtils.importESModule("resource://lima/LimaContainerPolicy.sys.mjs");
const idOf = name => name ? LimaContainers.containerOfFolder(containerFolder(name)) : 0;
const jar = (name, host = "") => Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: idOf(name), privateBrowsingId: 0 }))
  .filter(cookie => !host || cookie.host === host).map(cookie => cookie.name).sort();
/** The cookies' values are compared here and never leave this script. */
const holds = (name, cookie, value) => Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: idOf(name) })).some(item => item.name === cookie && item.value === value);
const bake = (container, name, value, { host = "bank.example", session = false, attributes = {}, sameSite = Ci.nsICookie.SAMESITE_STRICT, partitioned = false, httpOnly = true } = {}) =>
  Services.cookies.add(host, "/", name, value, true, httpOnly, session, Date.now() + 86400_000, { userContextId: container, ...attributes }, sameSite,
    Ci.nsICookie.SCHEME_HTTPS, partitioned);
const saved = async origin => Promise.all((await Services.logins.getAllLogins()).filter(login => login.origin === origin).map(async login => {
  const guid = login.QueryInterface(Ci.nsILoginMetaInfo).guid;
  return { username: login.username, login, tags: (await LimaContainerPolicy.loginTags())[guid] ?? [] };
}));
async function save(origin, username, password, container) {
  const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
  login.init(origin, origin, null, username, password, "user", "pass");
  const made = await Services.logins.addLoginAsync(login);
  if (container) await LimaContainerPolicy.tagLogin(made.QueryInterface(Ci.nsILoginMetaInfo).guid, container);
}
const card = answer => IOUtils.writeUTF8(PathUtils.join(Services.env.get("LIMA_DATA_DIR"), "unlock-card-standin"), answer);
"""

SHARE_FILL = SHARE + r"""
// What A has: in Bank, in another container, in no container, and private.
globalThis.limaPrivateSent ??= 0;
const original = LimaBridge.request;
LimaBridge.request = function (method, params) {
  if (method === "sync.publish" && ["signIns", "passwords"].includes(params?.kind)) globalThis.limaPrivateSent++;
  return original.call(this, method, params);
};
LimaContainers.create(win, { label: "Other", rename: false });
await until(() => containerFolder("Other"), 5000);
const bank = idOf("Bank");
Services.prefs.setStringPref("lima.privacy.forgetOnClose", JSON.stringify(["forget.example"]));
bake(bank, "sid", "bank-secret-one");
bake(bank, "brief", "bank-secret-brief", { session: true });
bake(bank, "embedded", "bank-secret-part", { host: "pay.example", sameSite: Ci.nsICookie.SAMESITE_NONE, partitioned: true, attributes: { partitionKey: "(https,shop.example)" } });
bake(bank, "forgotten", "bank-secret-forget", { host: "forget.example" });
bake(idOf("Other"), "other", "other-secret");
bake(0, "plain", "plain-secret");
bake(bank, "private", "private-secret", { attributes: { privateBrowsingId: 1 } });
await save("https://bank.example", "alice", "alice-password-one", bank);
await save("https://bank.example", "other-user", "other-password", idOf("Other"));
await save("https://plain.example", "plain-user", "plain-password", 0);
await LimaSync.syncNow(win);
await wait(2500);
const { kinds } = await call("sync.status");
return { off: kinds.signIns === false && kinds.passwords === false, sent: globalThis.limaPrivateSent, waiting: LimaSignInSync.debug().waiting };
"""

SHARE_REFUSED = SHARE + r"""
await card("cancelled");
await LimaSignInSync.setShared(win, "signIns", true);
let direct = "allowed";
try { await call("sync.setKind", { kind: "signIns", on: true }); } catch { direct = "refused"; }
const { kinds } = await call("sync.status");
await card("authenticated");
return { off: kinds.signIns === false, direct };
"""

SHARE_ON = SHARE + r"""
await card("authenticated");
for (const kind of args.kinds) await LimaSignInSync.setShared(win, kind, args.on ?? true);
const { kinds } = await call("sync.status");
return Object.fromEntries(args.kinds.map(kind => [kind, kinds[kind]]));
"""

SHARE_SETTINGS = r"""
const input = kind => document.querySelector(`.sync-kinds input[data-kind="${kind}"]`);
for (let i = 0; i < 100 && !(input("signIns") && !input("signIns").disabled); i++) await new Promise(r => setTimeout(r, 100));
const before = ["signIns", "passwords"].map(kind => input(kind)?.checked);
input("signIns").click();
await new Promise(r => setTimeout(r, 200));
const words = document.querySelector(".sync-share-confirm:not([hidden]) span")?.textContent ?? "", waits = !input("signIns").checked;
document.querySelector(".sync-confirm-share").click();
for (let i = 0; i < 150 && !input("signIns")?.checked; i++) await new Promise(r => setTimeout(r, 100));
return { before, words, waits, on: input("signIns").checked, passwords: input("passwords").checked };
"""

SHARE_B = SHARE + r"""
if (!containerFolder("Other")) { LimaContainers.create(win, { label: "Other", rename: false }); await until(() => containerFolder("Other"), 5000); }
const arrived = await until(() => jar("Money").includes("sid"), args.ms ?? 15000);
await wait(args.settle ?? 1000);
const embedded = Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: idOf("Money") })).find(cookie => cookie.name === "embedded");
const sid = Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: idOf("Money") })).find(cookie => cookie.name === "sid");
const brief = Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: idOf("Money") })).find(cookie => cookie.name === "brief");
const everywhere = Services.cookies.cookies.filter(cookie => cookie.originAttributes.userContextId !== idOf("Money")).map(cookie => cookie.name);
const logins = await saved("https://bank.example");
return { arrived: !!arrived, money: jar("Money"), other: jar("Other"), main: everywhere,
  same: holds("Money", "sid", "bank-secret-one") && holds("Money", "brief", "bank-secret-brief") && holds("Money", "embedded", "bank-secret-part"),
  sid: sid && { secure: sid.isSecure, httpOnly: sid.isHttpOnly, strict: sid.sameSite === Ci.nsICookie.SAMESITE_STRICT, lasts: !sid.isSession && sid.expiry > Date.now() + 80000_000 },
  brief: !!brief?.isSession, embedded: embedded && { key: embedded.originAttributes.partitionKey, partitioned: embedded.isPartitioned },
  logins: logins.map(item => ({ username: item.username, moneyOnly: JSON.stringify(item.tags) === JSON.stringify([idOf("Money")]) })),
  plain: (await saved("https://plain.example")).length };
"""

SHARE_LOGIN = SHARE + r"""
// The login as it is once `want` holds, compared here.
const found = async () => (await saved("https://bank.example")).find(item => item.username === "alice") ?? null;
const ok = async () => { const item = await found(); return args.gone ? !item : item?.login.password === args.password; };
if (args.set) {
  const item = await found(), bag = Cc["@mozilla.org/hash-property-bag;1"].createInstance(Ci.nsIWritablePropertyBag);
  bag.setProperty("password", args.set);
  await Services.logins.modifyLoginAsync(item.login, bag);
  return true;
}
if (args.remove) { await Services.logins.removeLoginAsync((await found()).login); return true; }
await until(ok, args.ms ?? 15000);
return await ok();
"""

SHARE_COOKIE = SHARE + r"""
const id = idOf(args.container);
if (args.set) bake(id, args.name, args.set, args.host ? { host: args.host } : {});
if (args.remove) Services.cookies.remove("bank.example", args.name, "/", { userContextId: id });
if (args.want) await until(() => holds(args.container, args.name, args.want), args.ms ?? 15000);
if (args.gone) await until(() => !jar(args.container).includes(args.name), args.ms ?? 15000);
if (args.settle) await wait(args.settle);
return { at: Date.now(), has: jar(args.container).includes(args.name), same: args.want ? holds(args.container, args.name, args.want) : null };
"""

SHARE_LABELS = SHARE + r"""
const tab = path => [...win.gBrowser.tabs].find(item => tabURL(item) === args.site + path);
if (args.until) await until(() => tab("/account?quiet")?.label === args.until, 15000);
await wait(args.settle ?? 0);
return { quiet: tab("/account?quiet")?.label, typed: tab("/account?typed")?.label };
"""

SHARE_LINK = SHARE + r"""
const status = await call("sync.status"), map = await LimaSync.currentMap(win);
const mine = [...map.nodes.values()].find(node => node.mac === status.mac && node.name === "Money");
for (const edge of map.edges.filter(item => item.a === mine.id || item.b === mine.id)) await LimaSync.disconnect(win, edge.id);
await until(() => !LimaSignInSync.debug().containers.length, 10000);
return LimaSignInSync.debug().containers.length;
"""

SHARE_SETUP_A = r"""
LimaContainers.create(win, { label: "Bank", rename: false });
await until(() => containerFolder("Bank"), 5000);
const { code } = await call("sync.pair", {});
await LimaSync.syncNow(win);
return { code, mac: (await call("sync.status")).mac };
"""

SECRETS = (b"bank-secret", b"other-secret", b"plain-secret", b"private-secret", b"alice-password", b"other-password", b"bank.example", b"alice")


def serve_account(root):
    """A site with a sign-in: /login and /logout set and clear an HttpOnly
    cookie, /account says in its title whether it has one."""
    class Account(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            signed = "session=" in (self.headers.get("Cookie") or "")
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            if self.path == "/login":
                self.send_header("Set-Cookie", "session=account-secret; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400")
            if self.path == "/logout":
                self.send_header("Set-Cookie", "session=; Path=/; HttpOnly; Max-Age=0")
            self.end_headers()
            self.wfile.write(f"<!doctype html><title>{'Signed in' if signed else 'Signed out'}</title><input id=field>".encode())
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Account)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


SHARE_VISIT = SHARE + r"""
const tab = win.gBrowser.addTrustedTab(args.url, { inBackground: false, userContextId: idOf(args.container) });
win.gBrowser.selectedTab = tab;
await until(() => tab.linkedBrowser.currentURI?.spec === args.url && !tab.hasAttribute("busy"), 10000);
if (args.keep) return tab.label;
win.gBrowser.removeTab(tab, { animate: false });
return true;
"""


def sign_ins(a, b, check, base):
    """Sign-ins and passwords in Bank (A) and Money (B), linked already."""
    filled = chrome(a, COMMON + SHARE_FILL)
    check(filled and filled.get("off"), f"both switches are off by default: {filled}")
    check(filled.get("sent") == 0 and filled.get("waiting") == 0, f"and nothing is sent or waits: {filled}")
    refused = chrome(a, COMMON + SHARE_REFUSED)
    check(refused.get("off") and refused.get("direct") == "refused", f"turning one on takes the unlock card: {refused}")
    check(chrome(a, COMMON + SHARE_ON, {"kinds": ["signIns", "passwords"]}) == {"signIns": True, "passwords": True}, "A turns both on")
    # B's are off: it takes nothing in.
    early = chrome(b, COMMON + SHARE_B, {"ms": 4000})
    check(not early.get("money") and not early.get("logins"), f"a Mac with the switches off takes nothing in: {early}")
    # B turns sign-ins on in Settings, and passwords as the Sync window does.
    chrome(b, COMMON + SHARE + 'await card("authenticated"); return true;')
    b.send("Marionette:SetContext", {"value": "content"})
    b.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=sync"})
    b.send("Marionette:SetContext", {"value": "chrome"})
    settings = content(b, SHARE_SETTINGS)
    check(settings.get("before") == [False, False] and settings.get("waits") and "Any Mac paired with your sync code" in settings.get("words", ""),
          f"Settings says who gets them before it asks: {settings}")
    check(settings.get("on") and settings.get("passwords") is False, f"then the switch is on, and only that one: {settings}")
    chrome(b, COMMON + SHARE_ON, {"kinds": ["passwords"]})
    got = chrome(b, COMMON + SHARE_B, {"settle": 2500})
    check(got.get("money") == ["brief", "embedded", "sid"], f"A's sign-ins in Bank are in Money, but not a site Lima forgets or a private window's: {got}")
    check(got.get("same"), "with the values A has")
    check(got.get("sid") == {"secure": True, "httpOnly": True, "strict": True, "lasts": True} and got.get("brief"), f"and their attributes: {got}")
    check(got.get("embedded") == {"key": "(https,shop.example)", "partitioned": True}, f"a partitioned cookie stays in its partition: {got}")
    check(not got.get("other") and not {"sid", "brief", "embedded", "other", "plain", "private", "forgotten"} & set(got.get("main") or []),
          f"nothing reaches another container or the main Space: {got}")
    check(got.get("logins") == [{"username": "alice", "moneyOnly": True}] and got.get("plain") == 0, f"only Bank's login comes, for Money alone: {got}")

    # Quiet once settled, and nothing readable on the relay.
    time.sleep(4)
    before = relay_rows(base)[0]
    time.sleep(10)
    check(relay_rows(base)[0] == before, f"the two Macs don't answer each other: {before} → {relay_rows(base)[0]}")
    raw = b"".join(path.read_bytes() for path in base.glob("relay.db*"))
    check(not any(secret in raw for secret in SECRETS), "the relay holds nothing readable")
    files = [path for mac in ("mac-a", "mac-b") for path in (base / mac / "runtime").rglob("*") if path.is_file()]
    check(files and not any(secret in path.read_bytes() for path in files for secret in SECRETS), "nor does either Mac's own data folder")

    # A real site: a page behind on B shows the sign-in by itself; one with typed text doesn't.
    server, site = serve_account(base)
    try:
        chrome(b, COMMON + SHARE_VISIT, {"url": f"{site}/account?typed", "container": "Money", "keep": True})
        page_input(b, [("click", "#field"), ("type", "draft")])
        chrome(b, COMMON + SHARE + 'const tab = win.gBrowser.addTrustedTab(args.url, { inBackground: false, userContextId: idOf("Money") });'
               "await until(() => tab.label === 'Signed out', 10000); const front = win.gBrowser.addTrustedTab('about:blank', {}); win.gBrowser.selectedTab = front; await wait(500); return true;",
               {"url": f"{site}/account?quiet"})
        start_labels = chrome(b, COMMON + SHARE_LABELS, {"site": site})
        check(start_labels == {"quiet": "Signed out", "typed": "Signed out"}, f"B's pages start signed out: {start_labels}")
        chrome(a, COMMON + SHARE_VISIT, {"url": f"{site}/login", "container": "Bank"})
        labels = chrome(b, COMMON + SHARE_LABELS, {"site": site, "until": "Signed in", "settle": 1500})
        check(labels == {"quiet": "Signed in", "typed": "Signed out"}, f"the page behind shows A's sign-in, the one with typed text waits: {labels}")
        chrome(a, COMMON + SHARE_VISIT, {"url": f"{site}/logout", "container": "Bank"})
        out = chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "session", "gone": True})
        check(not out["has"], "the site signing A out signs B out")
    finally:
        server.shutdown()

    # Either way: a sign-in on B reaches A, a sign-out on A reaches B.
    at = chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "sid", "set": "bank-secret-two"})["at"]
    seen = chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "sid", "want": "bank-secret-two"})
    check(seen["same"], "a newer sign-in on B reaches A")
    print(f"  a sign-in on B reached A in {seen['at'] - at} ms")
    chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "sid", "remove": True})
    check(not chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "sid", "gone": True})["has"], "signing out on A signs out on B")
    check(not chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "sid", "settle": 3000})["has"], "and it doesn't come back")
    chrome(b, COMMON + SHARE_LOGIN, {"set": "alice-password-two"})
    check(chrome(a, COMMON + SHARE_LOGIN, {"password": "alice-password-two"}), "a password changed on B changes on A")

    # B's switch off: nothing more comes, and what's there stays.
    chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "kept", "set": "bank-secret-kept"})
    check(chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "kept", "want": "bank-secret-kept"})["same"], "a cookie before the switch goes off")
    check(chrome(b, COMMON + SHARE_ON, {"kinds": ["signIns"], "on": False}) == {"signIns": False}, "B turns sign-ins off, without being asked")
    chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "after", "set": "bank-secret-after"})
    chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "kept", "remove": True})
    after = chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "after", "settle": 5000})
    kept = chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "kept"})
    check(not after["has"] and kept["has"], "a Mac with the switch off takes in no sign-in and no sign-out")
    chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "from-b", "set": "bank-secret-b", "host": "elsewhere.example"})
    check(not chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "from-b", "settle": 4000})["has"], "and sends none")
    # Passwords are still on: a removal follows.
    chrome(a, COMMON + SHARE_LOGIN, {"remove": True})
    check(chrome(b, COMMON + SHARE_LOGIN, {"gone": True}), "a password removed on A goes from Money")

    # Unlinked: nothing more comes, and nothing goes.
    chrome(b, COMMON + SHARE_ON, {"kinds": ["signIns"]})
    check(chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "after", "want": "bank-secret-after"})["same"], "on again, B catches up (A's sign-in there is the later one)")
    check(chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "from-b", "want": "bank-secret-b"})["same"], "and sends what it signed in to meanwhile")
    check(chrome(b, COMMON + SHARE_LINK) == 0, "B unlinks Money")
    chrome(a, COMMON + SHARE_COOKIE, {"container": "Bank", "name": "late", "set": "bank-secret-late"})
    late = chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "late", "settle": 5000})
    check(not late["has"] and chrome(b, COMMON + SHARE_COOKIE, {"container": "Money", "name": "after"})["has"], "an unlinked container keeps what it has and gets nothing more")


def sign_ins_only(app):
    """Only the sign-ins and passwords part, with Bank and Money linked first."""
    harness.APP = app
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lsl-", dir="/tmp") as base:
        base = Path(base)
        relay, harness.RELAY_URL = start_relay(base)
        sync_dir = base / "drive"
        sync_dir.mkdir()
        a = b = None
        try:
            a = start(base / "mac-a", sync_dir)
            b = start(base / "mac-b", sync_dir)
            made = chrome(a, COMMON + SHARE_SETUP_A)
            joined = chrome(b, COMMON + MAC_B_JOIN, {"code": made["code"], "a": made["mac"]})
            check(joined and joined.get("linked"), f"Money is linked to Bank: {joined}")
            time.sleep(3)
            sign_ins(a, b, check, base)
        finally:
            for lima in (a, b):
                if lima is not None and getattr(lima, "process", None) is not None:
                    try:
                        lima.quit()
                    except Exception:
                        lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync live (sign-ins):\n  " + "\n  ".join(problems))
    print("sync live (sign-ins and passwords): off by default and nothing sent; on, by the unlock card, they reached the linked container only, with their "
          "attributes; a page behind showed the sign-in and one with typed text waited; signing out, a changed and a removed password followed; "
          "a private window, a site Lima forgets, other containers and the main Space never shared; off and unlinked stopped it and deleted nothing")


def screenshots(folder):
    """Saves the window, light and dark, as `<name>-light.png` and `<name>-dark.png`."""
    import base64
    folder.mkdir(parents=True, exist_ok=True)

    def take(name, lima):
        for dark in (False, True):
            chrome(lima, SHOT_THEME, {"dark": dark})
            data = lima.send("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
            path = folder / f"{name}-{'dark' if dark else 'light'}.png"
            path.write_bytes(base64.b64decode(data))
            print(f"  saved {path}")
        Services_reset = 'Services.prefs.clearUserPref("lima.theme"); return true;'
        chrome(lima, Services_reset)
    return take


def tabs_only(app, shots_dir=None):
    """Only the tabs-in-use part: two Macs pair and go straight to it."""
    harness.APP = app
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lsl-", dir="/tmp") as base:
        base = Path(base)
        server, pages = serve_pages(base / "pages")
        relay, harness.RELAY_URL = start_relay(base)
        sync_dir = base / "drive"
        sync_dir.mkdir()
        a = b = None
        try:
            a = start(base / "mac-a", sync_dir)
            b = start(base / "mac-b", sync_dir)
            code = chrome(a, 'const { code } = await call("sync.pair", {}); return code;')
            check(chrome(b, 'await call("sync.pair", { code: args.code }); return (await call("sync.status")).paired;', {"code": code}), "B pairs")
            tabs_in_use(a, b, check, pages, screenshots(shots_dir) if shots_dir else None)
        finally:
            for lima in (a, b):
                if lima is not None and getattr(lima, "process", None) is not None:
                    try:
                        lima.quit()
                    except Exception:
                        lima.shut_down()
            relay.terminate()
            server.shutdown()
    if problems:
        raise SystemExit("sync live (tabs in use):\n  " + "\n  ".join(problems))
    print("sync live (tabs in use): marked at once, view only with the bar and the edge, followed live (typing and scrolling, never a password "
          "or card number), taken over and back by the first click, a refusal and no answer")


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
            gone = wait_for(lambda: (lambda s: s if not any("bank-jan" in row and not row.startswith("~") for row in s["containers"]["Bank"] or []) else None)(chrome(a, COMMON + STATE)), 30, 1.5)
            check(gone is not None, "B's closed tab isn't one A's Bank keeps any more")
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

            # ---- Tabs in use: view only, Take Over and Take Back, a refusal.
            server, pages = serve_pages(base / "pages")
            try:
                tabs_in_use(a, b, check, pages)
            finally:
                server.shutdown()

            # ---- Cookbook timers follow between the two Macs.
            recipe_timers(a, b, check)

            # ---- Sign-ins and passwords, then Money linked again for what follows.
            sign_ins(a, b, check, base)
            chrome(b, COMMON + B_LINK, {"a": made["mac"]})
            time.sleep(4)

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
          "into an open editor, showed a page in use on the other Mac view only and following it live, took it over and back on the first click, "
          "and Turn Off stopped it")


if __name__ == "__main__":
    if "--timers" in sys.argv:
        timers_only(Path(sys.argv[1]))
    elif "--sign-ins" in sys.argv:
        sign_ins_only(Path(sys.argv[1]))
    elif "--tabs" in sys.argv:
        shots = next((arg.split("=", 1)[1] for arg in sys.argv if arg.startswith("--shots=")), None)
        tabs_only(Path(sys.argv[1]), Path(shots) if shots else None)
    else:
        main(Path(sys.argv[1]))
