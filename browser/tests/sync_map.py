#!/usr/bin/env python3
"""The Sync window, in packaged Lima: setting sync up, and drawing links.

Two Macs are two profiles and runtimes on one stand-in iCloud account,
syncing through Lima's relay (services/sync-relay/relay.py, on a free local
port), one after the other:

  1. Mac A opens Sync from ⌘K. It walks through setup: Turn On Sync shows
     a code and What syncs; Everything turns every kind on but sign-ins.
     The map has this Mac's column (its Spaces, the main one marked, and a
     container) and a column waiting for the other Mac, with the code. A
     has a Space "Recipes" with a pinned tab, and a container "Bank".
  2. Mac B (Spaces "Cooking", container "Money") joins with the code in the
     window. A's column appears with its Spaces and container, same-name
     Spaces already linked. B links Cooking to A's Recipes from the panel
     (the keyboard way) and drags Money onto A's Bank (the pointer way). A's
     pinned tab arrives in Cooking; Money takes the channel Bank has. A
     Space can't link to a container (it says why), and a link can be cut.
  3. Mac A again: the map shows B and both links; B's pinned tab arrives in
     Recipes, and Bank is linked to Money. Settings → Sync says so.

    python3 browser/tests/sync_map.py build/Lima.app
"""
import base64
import os
import sys
import tempfile
from pathlib import Path

import sync_everything as harness
from sync_everything import chrome, start, start_relay

COMMON = r"""
const { LimaSyncMap } = ChromeUtils.importESModule("resource://lima/LimaSyncMap.sys.mjs");
const { LimaZen } = ChromeUtils.importESModule("resource://lima/LimaZenAdapter.sys.mjs");
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const spaceNamed = name => LimaZen.spaces(win).find(space => space.name === name);
async function makeSpace(name) { return spaceNamed(name) ?? await win.gZenWorkspaces.createAndSaveWorkspace(name, undefined, false); }
function pinIn(space, url, title) {
  const tab = win.gBrowser.addTrustedTab(url, { createLazyBrowser: true, lazyTabTitle: title, inBackground: true });
  LimaZen.moveTabToSpace(win, tab, space.uuid);
  win.gBrowser.pinTab(tab);
  return tab;
}
const pinnedIn = name => [...LimaZen.allTabs(win)].filter(tab => tab.pinned && !tab.hasAttribute("zen-essential")
  && ((tab.getAttribute("zen-workspace-id") || tab.closest("zen-workspace")?.id || tab.group?.getAttribute?.("zen-workspace-id")) === spaceNamed(name)?.uuid)).map(tab => `${tabURL(tab)} ${tab.getAttribute("label") ?? ""}`);
async function openSync() {
  const { LimaCommands } = ChromeUtils.importESModule("resource://lima/LimaCommands.sys.mjs");
  const command = LimaCommands.get?.("sync") ?? LimaCommands.all?.().find(item => item.id === "sync");
  if (command?.run) await command.run({ win }); else await LimaSyncMap.open(win);
  const view = await until(() => LimaSyncMap.view, 10000);
  await until(() => view.root.querySelector(".sync-setup, .sync-board"), 15000);
  return view;
}
const q = (view, selector) => view.root.querySelector(selector);
const qa = (view, selector) => [...view.root.querySelectorAll(selector)];
const idle = view => until(() => !view.busy && !view.root.hasAttribute("busy"), 20000);
/** The window as a picture (for SYNC_MAP_SHOTS), in light and dark. */
function shot(view, label) {
  if (!args.shots) return {};
  const out = {};
  for (const theme of ["light", "dark"]) {
    view.doc.documentElement.setAttribute("lima-theme", theme);
    const canvas = view.doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    const width = view.win.innerWidth, height = view.win.innerHeight;
    canvas.width = width * 2; canvas.height = height * 2;
    const ctx = canvas.getContext("2d");
    ctx.scale(2, 2);
    ctx.drawWindow(view.win, 0, 0, width, height, "white");
    out[`${label}-${theme}`] = canvas.toDataURL("image/png");
  }
  return out;
}
const node = (view, mac, type, name) => qa(view, ".sync-node").find(button => button.dataset.node === [mac, type, name].join("\u0001"));
"""

MAC_A = r"""
const recipes = await makeSpace("Recipes");
pinIn(recipes, "https://example.org/from-a", "From A");
LimaContainers.create(win, { label: "Bank", rename: false });
const view = await openSync();
const shots = shot(view, "setup");
const setup = { turnOn: !!q(view, ".sync-turn-on"), join: !!q(view, ".sync-join-code") };
q(view, ".sync-turn-on").click();
await until(() => q(view, ".sync-board"), 20000);
await idle(view);
const sheetOpen = !!q(view, ".sync-sheet");
q(view, '.sync-preset[data-preset="everything"]').click();
await idle(view);
await until(() => q(view, '.sync-preset[data-preset="everything"]')?.getAttribute("aria-checked") === "true", 15000);
const kinds = Object.fromEntries(qa(view, ".sync-kind input[data-kind]").map(input => [input.dataset.kind, input.checked]));
Object.assign(shots, shot(view, "what-syncs"));
const status = await call("sync.status");
const me = status.mac;
const column = q(view, `.sync-mac[data-mac="${me}"]`);
const result = {
  setup, sheetOpen, kinds, mac: me, code: status.code, shots,
  columns: qa(view, ".sync-mac").length,
  waitingCode: q(view, ".sync-mac-waiting code")?.textContent ?? "",
  spaces: [...column.querySelectorAll('.sync-node[data-type="space"] .sync-name')].map(n => n.textContent),
  main: column.querySelector('.sync-node[data-type="space"] .sync-main')?.textContent ?? "",
  containers: [...column.querySelectorAll('.sync-node[data-type="container"] .sync-name')].map(n => n.textContent),
};
await LimaSync.syncNow(win);
view.win.close();
return result;
"""

MAC_B = r"""
const cooking = await makeSpace("Cooking");
pinIn(cooking, "https://example.org/from-b", "From B");
LimaContainers.create(win, { label: "Money", rename: false });
const view = await openSync();
q(view, ".sync-join-code").value = args.code;
q(view, ".sync-join").click();
await until(() => q(view, ".sync-board"), 20000);
await idle(view);
await until(() => q(view, `.sync-mac[data-mac="${args.a}"]`), 20000);
await view.refresh();
const status = await call("sync.status");
const me = status.mac;
const sameName = view.map.edges.filter(edge => edge.by === "name").length;
// A Space can't link to a container: the panel says why.
node(view, me, "space", "Cooking").click();
const blocked = qa(view, ".sync-target").find(button => button.dataset.target === [args.a, "container", "Bank"].join("\u0001"));
const blockedWhy = blocked ? { disabled: blocked.disabled, title: blocked.title } : null;
// The keyboard way: Cooking → A's Recipes from the panel.
qa(view, ".sync-target").find(button => button.dataset.target === [args.a, "space", "Recipes"].join("\u0001")).click();
await idle(view);
await until(() => view.map.edges.some(edge => edge.by === "drawn"), 15000);
// The pointer way: drag Money onto A's Bank.
const from = node(view, me, "container", "Money").getBoundingClientRect();
const to = node(view, args.a, "container", "Bank").getBoundingClientRect();
const pointer = (target, type, x, y, buttons) => target.dispatchEvent(new view.win.PointerEvent(type, { bubbles: true, cancelable: true,
  composed: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, pointerType: "mouse", isPrimary: true }));
const at = (box) => [box.left + box.width / 2, box.top + box.height / 2];
const [x1, y1] = at(from), [x2, y2] = at(to);
pointer(node(view, me, "container", "Money"), "pointerdown", x1, y1, 1);
for (let i = 1; i <= 8; i++) { pointer(view.root, "pointermove", x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8, 1); await wait(30); }
const lineWhileDragging = !!view.svg.querySelector(".sync-drag-line");
const dropOK = node(view, args.a, "container", "Bank").getAttribute("data-drop");
pointer(node(view, args.a, "container", "Bank"), "pointerup", x2, y2, 0);
await wait(100);
await idle(view);
await until(() => view.map.edges.filter(edge => edge.by === "drawn").length === 2, 15000);
const lines = view.svg.querySelectorAll(".sync-line").length;
q(view, ".sync-sheet-done")?.click();
await wait(100);
node(view, me, "container", "Money").click();
await wait(200);
const shots = shot(view, "map");
await LimaSync.syncNow(win);
await until(() => pinnedIn("Cooking").some(url => /from-a|From A/.test(url)), 20000);
const keys = JSON.parse(Services.prefs.getStringPref("lima.sync.spaceKeys", "{}"));
const choices = JSON.parse(Services.prefs.getStringPref("lima.sync.containers", "{}"));
// A link can be cut, and drawn again.
const cutEdge = view.map.edges.find(edge => edge.by === "drawn" && edge.a.includes("\u0001space\u0001"));
view.selected = { edge: cutEdge.id };
view.render();
q(view, ".sync-panel-end .sync-disconnect").click();
await idle(view);
const afterCut = view.map.edges.filter(edge => edge.by === "drawn").length;
node(view, me, "space", "Cooking").click();
qa(view, ".sync-target").find(button => button.dataset.target === [args.a, "space", "Recipes"].join("\u0001")).click();
await idle(view);
const relinked = view.map.edges.filter(edge => edge.by === "drawn").length;
await LimaSync.syncNow(win);
view.win.close();
return { shots, me, columns: view.map.macs.length, sameName, blockedWhy, lineWhileDragging, dropOK, lines,
  cooking: pinnedIn("Cooking"), keys, choices: Object.values(choices), afterCut, relinked };
"""

MAC_A_AGAIN = r"""
await LimaSync.syncNow(win);
await until(() => pinnedIn("Recipes").some(url => /from-b|From B/.test(url)), 20000);
const view = await openSync();
await until(() => view.map?.macs.length === 2, 15000);
const drawn = view.map.edges.filter(edge => edge.by === "drawn").length;
const choices = JSON.parse(Services.prefs.getStringPref("lima.sync.containers", "{}"));
view.win.close();
const keys = JSON.parse(Services.prefs.getStringPref("lima.sync.spaceKeys", "{}"));
const summary = await LimaSync.mapSummary(win);
return { recipes: pinnedIn("Recipes"), drawn, keys, choices: Object.values(choices),
  summary: Object.fromEntries(summary.items.map(item => [item.name, item.text])) };
"""


def main(app):
    harness.APP = app
    problems = []

    def check(ok, message):
        if not ok:
            problems.append(message)

    with tempfile.TemporaryDirectory(prefix="lsm-", dir="/tmp") as base:
        base = Path(base)
        relay, harness.RELAY_URL = start_relay(base)
        drive = base / "CloudDocs"
        drive.mkdir()
        sync_dir = drive / "Lima Notebook Sync"
        lima = None
        try:
            lima = start(base / "mac-a", sync_dir)
            shots = os.environ.get("SYNC_MAP_SHOTS")
            a = chrome(lima, COMMON + MAC_A, {"shots": bool(shots)})
            if not a or "error" in a:
                raise RuntimeError(f"Mac A: {a}")
            check(a["setup"] == {"turnOn": True, "join": True}, f"Sync starts with setup: {a['setup']}")
            check(a["sheetOpen"], "after Turn On Sync, What syncs opens")
            check(all(on for kind, on in a["kinds"].items() if kind != "cookies") and not a["kinds"].get("cookies"),
                  f"Everything turns every kind on but sign-ins: {a['kinds']}")
            check(a["columns"] == 2 and a["waitingCode"] == a["code"], f"the map waits for the other Mac with the code: {a['columns']} {a['waitingCode']!r}")
            check("Recipes" in a["spaces"] and a["main"] == "Main", f"this Mac's Spaces, the main one marked: {a['spaces']} {a['main']!r}")
            check(a["containers"] == ["Bank"], f"this Mac's containers: {a['containers']}")
            lima.quit()
            lima = None

            lima = start(base / "mac-b", sync_dir)
            b = chrome(lima, COMMON + MAC_B, {"code": a["code"], "a": a["mac"], "shots": bool(shots)})
            if shots:
                Path(shots).mkdir(parents=True, exist_ok=True)
                for name, data in {**a.get("shots", {}), **b.get("shots", {})}.items():
                    (Path(shots) / f"{name}.png").write_bytes(base64.b64decode(data.split(",", 1)[1]))
            if not b or "error" in b:
                raise RuntimeError(f"Mac B: {b}")
            check(b["columns"] == 2, f"B's map shows both Macs: {b['columns']}")
            check(b["sameName"] >= 1, "Spaces with the same name (the main Spaces) are linked already")
            check(b["blockedWhy"] and b["blockedWhy"]["disabled"] and "main Space" in b["blockedWhy"]["title"],
                  f"a Space can't link to a container, and says why: {b['blockedWhy']}")
            check(b["lineWhileDragging"] and b["dropOK"] == "ok", f"dragging draws a line and marks where it can go: {b['lineWhileDragging']} {b['dropOK']}")
            check(b["lines"] >= 3, f"the map draws every link: {b['lines']}")
            check(any("from-a" in url or "From A" in url for url in b["cooking"]), f"A's pinned tab arrives in Cooking: {b['cooking']}")
            check(b["keys"].get("Cooking", "").startswith("\u0002"), f"Cooking takes the group's key: {b['keys']}")
            check(any(choice.get("mode") == "map" and choice.get("channel", "").startswith("c:") for choice in b["choices"]),
                  f"Money takes the channel its link makes: {b['choices']}")
            check(b["afterCut"] == 1 and b["relinked"] == 2, f"a link can be cut and drawn again: {b['afterCut']} {b['relinked']}")
            lima.quit()
            lima = None

            lima = start(base / "mac-a-again", sync_dir, again=base / "mac-a")
            again = chrome(lima, COMMON + MAC_A_AGAIN)
            if not again or "error" in again:
                raise RuntimeError(f"Mac A again: {again}")
            check(any("from-b" in url or "From B" in url for url in again["recipes"]), f"B's pinned tab arrives in Recipes: {again['recipes']}")
            check(again["drawn"] == 2, f"A's map shows B's links: {again['drawn']}")
            check(again["keys"].get("Recipes") == b["keys"].get("Cooking"), f"Recipes and Cooking share a key: {again['keys']} {b['keys']}")
            check(any(choice.get("mode") == "map" for choice in again["choices"]), f"Bank is linked: {again['choices']}")
            check("Cooking on" in again["summary"].get("Recipes", "") and "Money on" in again["summary"].get("Bank", ""),
                  f"Settings → Sync says what each syncs with: {again['summary']}")
            lima.quit()
            lima = None
        finally:
            if lima is not None and getattr(lima, "process", None) is not None:
                lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync map:\n  " + "\n  ".join(problems))
    print("sync map: setup, What syncs presets, both Macs on one map, links drawn from the panel and by dragging, cut and redrawn; "
          "linked Spaces with different names and linked containers synced through the relay")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
