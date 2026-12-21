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
  5. B turns sync off in Settings → Sync: its logs leave the relay, A's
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
          "followed moves and removals pushed, went quiet, left out the AI workspace's folder and hidden Spaces, and Turn Off stopped it")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
