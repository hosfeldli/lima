#!/usr/bin/env python3
"""The Sync window, in packaged Lima: setting sync up, and drawing links.

Two Macs are two profiles and runtimes,
syncing through Lima's relay (services/sync-relay/relay.py, on a free local
port), one after the other:

  1. Mac A opens Sync from ⌘K. It walks through setup: Turn On Sync shows
     a code and What syncs, which has exactly five switches (Notebook,
     Cookbook, live pages in linked containers, and, off, sharing sign-ins
     and saved passwords, which say who gets them and wait for Touch ID)
     and no preset: nothing
     switches everything on. Turning the Notebook on turns it on.
     The map has this Mac's column (only its containers, Bank and Work: no
     Spaces) and a column waiting for the other Mac, with the code. A's
     Bank has a folder with a tab in it.
  2. Mac B (containers Money and Work) joins with the code in the window.
     A's column appears with its containers, and nothing is linked on its
     own: Work and Work are offered as a suggestion. A container can't link
     to one on its own Mac (it says why). B links Money to A's Bank from
     the panel (the keyboard way) and drags its Work onto A's Work (the
     pointer way). Money takes Bank's folder and tab, and both links make
     channels; a link can be cut and drawn again.
  3. Mac A again: the map shows B and both links, Bank is linked to Money,
     and Settings → Sync says so.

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
const { putAt } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const containerFolder = name => [...win.gBrowser.tabGroups].find(group => group.isZenFolder && group.label === name && LimaContainers.isContainer(group)) ?? null;
async function makeContainer(name) {
  LimaContainers.create(win, { label: name, rename: false });
  return until(() => containerFolder(name), 5000);
}
/** A container's folders and tabs, as "▸Folder" and "·Folder url" rows. */
function inside(name) {
  const folder = containerFolder(name);
  if (!folder) return null;
  const out = [];
  const walk = (home, path) => {
    for (const node of home.children) {
      if (node.isZenFolder) { out.push(`▸${[...path, node.label].join("/")}`); walk(node.groupContainer ?? node, [...path, node.label]); }
      else if (node.localName === "tab" && !node.hasAttribute("zen-empty-tab")) out.push(`·${path.join("/")} ${tabURL(node)}`);
    }
  };
  walk(folder.groupContainer ?? folder, []);
  return out;
}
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
const node = (view, mac, name) => qa(view, ".sync-node").find(button => button.dataset.node === [mac, "container", name].join("\u0001"));
"""

MAC_A = r"""
const bank = await makeContainer("Bank");
await makeContainer("Work");
const bankId = LimaContainers.containerOfFolder(bank);
const statements = win.gZenFolders.createFolder([], { label: "Statements", workspaceId: win.gZenWorkspaces.activeWorkspace });
putAt(win, statements, { parent: bank.id, space: win.gZenWorkspaces.activeWorkspace, pinned: true, before: [], after: [] });
const jan = win.gBrowser.addTrustedTab("https://example.org/bank-jan", { createLazyBrowser: true, lazyTabTitle: "Jan", inBackground: true, userContextId: bankId });
statements.addTabs([jan]);
const view = await openSync();
const shots = shot(view, "setup");
const setup = { turnOn: !!q(view, ".sync-turn-on"), join: !!q(view, ".sync-join-code") };
q(view, ".sync-turn-on").click();
await until(() => q(view, ".sync-board"), 20000);
await idle(view);
const sheetOpen = !!q(view, ".sync-sheet");
const presets = qa(view, ".sync-preset, .sync-presets").length;
const notebook = q(view, '.sync-kind input[data-kind="notebook"]');
if (notebook && !notebook.checked) { notebook.click(); await idle(view); }
await until(() => q(view, '.sync-kind input[data-kind="notebook"]')?.checked, 15000);
const kinds = Object.fromEntries(qa(view, ".sync-kind input[data-kind]").map(input => [input.dataset.kind, input.checked]));
Object.assign(shots, shot(view, "what-syncs"));
// Sharing sign-ins says who gets them, and Touch ID refused leaves it off.
const card = answer => IOUtils.writeUTF8(PathUtils.join(Services.env.get("LIMA_DATA_DIR"), "unlock-card-standin"), answer);
const share = { off: null, words: "", refused: null, on: null };
const signIns = () => q(view, '.sync-kind input[data-kind="signIns"]');
const press = async answer => { await card(answer); signIns().click(); await until(() => q(view, ".sync-confirm-share"), 3000);
  share.words = q(view, ".sync-share-confirm p")?.textContent ?? ""; share.off = !signIns().checked;
  if (answer === "authenticated") Object.assign(shots, shot(view, "share-sign-ins"));
  q(view, ".sync-confirm-share").click(); await idle(view); return signIns()?.checked; };
share.refused = await press("cancelled");
share.on = await press("authenticated");
signIns().click(); await idle(view);
await until(() => signIns() && !signIns().checked, 5000);
share.offAgain = (await call("sync.status")).kinds.signIns === false;
const status = await call("sync.status");
const me = status.mac;
const column = q(view, `.sync-mac[data-mac="${me}"]`);
const result = {
  share, setup, sheetOpen, presets, kinds, mac: me, code: status.code, shots, runtimeKinds: Object.keys(status.kinds ?? {}).sort(),
  columns: qa(view, ".sync-mac").length,
  waitingCode: q(view, ".sync-mac-waiting code")?.textContent ?? "",
  spaces: column.querySelectorAll('.sync-node[data-type="space"], .sync-main').length,
  containers: [...column.querySelectorAll('.sync-node[data-type="container"] .sync-name')].map(n => n.textContent),
  turnOff: !!q(view, ".sync-turn-off"),
  bank: inside("Bank"),
};
await LimaSync.syncNow(win);
view.win.close();
return result;
"""

MAC_B = r"""
await makeContainer("Money");
await makeContainer("Work");
const view = await openSync();
q(view, ".sync-join-code").value = args.code;
q(view, ".sync-join").click();
await until(() => q(view, ".sync-board"), 20000);
await idle(view);
await until(() => q(view, `.sync-mac[data-mac="${args.a}"]`), 20000);
await view.refresh();
const status = await call("sync.status");
const me = status.mac;
const linkedOnTheirOwn = view.map.edges.length;
const tip = q(view, ".sync-tip")?.textContent ?? "";
const spaces = qa(view, '.sync-node[data-type="space"]').length;
// A container can't link to one on its own Mac: the panel only offers the other Mac's.
node(view, me, "Money").click();
const own = qa(view, ".sync-target").some(button => button.dataset.target === [me, "container", "Work"].join("\u0001"));
const offered = qa(view, ".sync-target").map(button => button.dataset.target.split("\u0001")[2]).sort();
// The keyboard way: Money → A's Bank from the panel.
qa(view, ".sync-target").find(button => button.dataset.target === [args.a, "container", "Bank"].join("\u0001")).click();
await idle(view);
await until(() => view.map.edges.length === 1, 15000);
// The pointer way: drag Work onto A's Work.
const from = node(view, me, "Work").getBoundingClientRect();
const to = node(view, args.a, "Work").getBoundingClientRect();
const pointer = (target, type, x, y, buttons) => target.dispatchEvent(new view.win.PointerEvent(type, { bubbles: true, cancelable: true,
  composed: true, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, pointerType: "mouse", isPrimary: true }));
const at = (box) => [box.left + box.width / 2, box.top + box.height / 2];
const [x1, y1] = at(from), [x2, y2] = at(to);
pointer(node(view, me, "Work"), "pointerdown", x1, y1, 1);
for (let i = 1; i <= 8; i++) { pointer(view.root, "pointermove", x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8, 1); await wait(30); }
const lineWhileDragging = !!view.svg.querySelector(".sync-drag-line");
const dropOK = node(view, args.a, "Work").getAttribute("data-drop");
const dropOwn = node(view, me, "Money").getAttribute("data-drop");
pointer(node(view, args.a, "Work"), "pointerup", x2, y2, 0);
await wait(100);
await idle(view);
await until(() => view.map.edges.length === 2, 15000);
const lines = view.svg.querySelectorAll(".sync-line").length;
q(view, ".sync-sheet-done")?.click();
await wait(100);
node(view, me, "Money").click();
await wait(200);
const shots = shot(view, "map");
await LimaSync.syncNow(win);
const choices = JSON.parse(Services.prefs.getStringPref("lima.sync.containers", "{}"));
// A link can be cut, and drawn again.
const cutEdge = view.map.edges.find(edge => edge.a.endsWith("\u0001Work") || edge.b.endsWith("\u0001Work"));
view.selected = { edge: cutEdge.id };
view.render();
q(view, ".sync-panel-end .sync-disconnect").click();
await idle(view);
const afterCut = view.map.edges.length;
node(view, me, "Work").click();
qa(view, ".sync-target").find(button => button.dataset.target === [args.a, "container", "Work"].join("\u0001")).click();
await idle(view);
const relinked = view.map.edges.length;
await LimaSync.syncNow(win);
view.win.close();
return { shots, me, columns: view.map.macs.length, linkedOnTheirOwn, tip, spaces, own, offered, lineWhileDragging, dropOK, dropOwn, lines,
  money: inside("Money"), choices: Object.values(choices), afterCut, relinked };
"""

MAC_A_AGAIN = r"""
await LimaSync.syncNow(win);
const view = await openSync();
await until(() => view.map?.macs.length === 2, 15000);
await until(() => view.map.edges.length === 2, 15000);
const drawn = view.map.edges.length;
const choices = JSON.parse(Services.prefs.getStringPref("lima.sync.containers", "{}"));
view.win.close();
const summary = await LimaSync.mapSummary(win);
// Now linked, Bank's folder and tab go out on its channel for Money.
await LimaSync.syncNow(win);
const sent = (await call("sync.records", { kind: "containerTabs" })).records ?? [];
const bankTree = sent.flatMap(record => (record.v?.items ?? []).map(item => `${item.folder ? "▸" : "·"}${(item.path ?? []).join("/")}${item.folder ? "" : " " + item.url}`));
return { drawn, bankTree, choices: Object.values(choices), bank: inside("Bank"),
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
            check(a["kinds"] == {"notebook": True, "cookbook": True, "containerTabs": True, "signIns": False, "passwords": False},
                  f"What syncs has exactly the Notebook, the Cookbook and linked containers' live pages, and sign-ins and passwords, off: {a['kinds']}")
            share = a["share"]
            check(share["off"] and "Any Mac paired with your sync code" in share["words"], f"Share sign-ins says who gets them first: {share}")
            check(share["refused"] is False and share["on"] is True and share["offAgain"], f"and is on only once it's you: {share}")
            check(a["presets"] == 0, f"no preset, so nothing switches everything on: {a['presets']}")
            check(a["runtimeKinds"] == ["containerTabs", "cookbook", "links", "macs", "passwords", "signIns"], f"the runtime knows only those kinds and the map's: {a['runtimeKinds']}")
            check(a["columns"] == 2 and a["waitingCode"] == a["code"], f"the map waits for the other Mac with the code: {a['columns']} {a['waitingCode']!r}")
            check(a["spaces"] == 0, "no Spaces on the map")
            check(sorted(a["containers"]) == ["Bank", "Work"], f"this Mac's containers: {a['containers']}")
            check(a["turnOff"], "the window offers Turn Off Sync")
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
            check(b["linkedOnTheirOwn"] == 0 and ("same name" in b["tip"] or "is a container here and on" in b["tip"]) and "Link Them" in b["tip"], f"nothing links on its own; same names are a suggestion: {b['linkedOnTheirOwn']} {b['tip']!r}")
            check(b["spaces"] == 0, "no Spaces on B's map either")
            check(not b["own"] and b["offered"] == ["Bank", "Work"], f"a container is offered only the other Mac's containers: {b['offered']}")
            check(b["lineWhileDragging"] and b["dropOK"] == "ok" and b["dropOwn"] is None,
                  f"dragging draws a line and marks only the other Mac's containers: {b['lineWhileDragging']} {b['dropOK']} {b['dropOwn']}")
            check(b["lines"] == 2, f"the map draws every link: {b['lines']}")
            check(len(b["choices"]) == 2 and all(choice.get("mode") == "map" and choice.get("channel", "").startswith("c:") for choice in b["choices"]),
                  f"both linked containers take a container channel: {b['choices']}")
            check(b["afterCut"] == 1 and b["relinked"] == 2, f"a link can be cut and drawn again: {b['afterCut']} {b['relinked']}")
            lima.quit()
            lima = None

            lima = start(base / "mac-a-again", sync_dir, again=base / "mac-a")
            again = chrome(lima, COMMON + MAC_A_AGAIN)
            if not again or "error" in again:
                raise RuntimeError(f"Mac A again: {again}")
            check("▸Statements" in again["bankTree"] and "·Statements https://example.org/bank-jan" in again["bankTree"],
                  f"once linked, Bank's folder and its tab go to Money: {again['bankTree']}")
            check(again["drawn"] == 2, f"A's map shows B's links: {again['drawn']}")
            check(len(again["choices"]) == 2 and all(choice.get("mode") == "map" for choice in again["choices"]), f"Bank and Work are linked: {again['choices']}")
            check("Money on" in again["summary"].get("Bank", "") and "Work on" in again["summary"].get("Work", ""),
                  f"Settings → Sync says what each container syncs with: {again['summary']}")
            lima.quit()
            lima = None
        finally:
            if lima is not None and getattr(lima, "process", None) is not None:
                lima.shut_down()
            relay.terminate()
    if problems:
        raise SystemExit("sync map:\n  " + "\n  ".join(problems))
    print("sync map: setup, What syncs with its switches (sharing sign-ins only by the unlock card) and no preset, both Macs on one map with only containers, container links drawn from the panel and by "
          "dragging, cut and redrawn, and a linked container's folder synced through the relay")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
