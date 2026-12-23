#!/usr/bin/env python3
"""Canvases and research boards by hand, in packaged Lima.

Everything an app can do to a canvas over MCP (canvas_add, canvas_update,
canvas_delete, canvas_arrange, canvas_order, the research board tools), a
person does here with real pointer and key events: double-click to write,
the toolbar and the Insert menu, drag from a block's edge dot to connect
(or to empty space for a new connected block), right-click for colour,
text style, stacking, grouping and connector labels, a drag box and ⇧-click
to select several, move, resize, ⌘C/⌘V, Delete with Undo (the toast and
⌘Z), paste an address, drop a tab, a note and a picture, pinch and scroll,
and ⇧F10 for the menu without a mouse. Where an app makes the same thing,
the test asks it to over MCP and compares: sizes, colours, layouts and
stacking match. See docs/architecture/notes-canvas-parity.md.

  python3 browser/tests/canvas_hands.py build/Lima.app [screenshot-dir]
"""
import base64
import json
from pathlib import Path
import sys
import tempfile
import time
import traceback

from lima_fixture import Lima
from mcp_server import Client
from notes_editor import ENTER, ESCAPE, META, Session, check, wait_for

SHIFT = ""
ALT = ""
BACKSPACE = ""
F10 = ""
ARROW_DOWN = ""
# A 1×1 PNG.
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="


def pointer(session, steps):
    """Real mouse events. Each step: ("move", x, y[, ms]), ("down", button), ("up", button), ("pause", ms)."""
    actions = []
    for step in steps:
        if step[0] == "move":
            actions.append({"type": "pointerMove", "origin": "viewport", "x": int(step[1]), "y": int(step[2]), "duration": step[3] if len(step) > 3 else 0})
        elif step[0] == "down":
            actions.append({"type": "pointerDown", "button": step[1] if len(step) > 1 else 0})
        elif step[0] == "up":
            actions.append({"type": "pointerUp", "button": step[1] if len(step) > 1 else 0})
        else:
            actions.append({"type": "pause", "duration": step[1]})
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": actions}]})
    session.send("WebDriver:ReleaseActions", {})


def click(session, at, button=0, count=1):
    steps = [("move", *at)]
    for _ in range(count):
        steps += [("down", button), ("up", button)]
    pointer(session, steps)
    time.sleep(0.25)


def drag(session, start, end, *, modifiers=()):
    if modifiers:
        session.send("Marionette:SetContext", {"value": "content"})
    pointer(session, [("move", *start), ("down", 0), ("move", start[0] + 4, start[1] + 4, 50),
                      ("move", (start[0] + end[0]) / 2, (start[1] + end[1]) / 2, 120), ("move", *end, 120), ("up", 0)])
    time.sleep(0.5)


def search_open(session):
    return session.chrome('return document.getElementById("lima-search-scrim")?.hidden === false;')


def screen(session, point):
    at = session.content("return page.limaCanvas.toScreen(args.point);", point=point)
    return [at["x"], at["y"]]


def centre_of(session, block_id):
    return session.content("""
      const rect = document.querySelector(`.block[data-id="${args.id}"]`).getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    """, id=block_id)


def handle_of(session, block_id, side="e"):
    return session.content("""
      const block = document.querySelector(`.block[data-id="${args.id}"]`);
      const rect = block.querySelector(`.connect-handle[data-side="${args.side}"]`).getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    """, id=block_id, side=side)


def menu_item(session, label):
    """Clicks a menu item (or a row chip) by its label, as a person would."""
    at = session.content("""
      for (let i = 0; i < 20 && !document.querySelector(".canvas-menu"); i++) await wait(50);
      const items = [...document.querySelectorAll(".canvas-menu button")];
      const item = items.find(node => (node.getAttribute("aria-label") ?? node.textContent).trim().startsWith(args.label));
      if (!item) return { missing: items.map(node => node.getAttribute("aria-label") ?? node.textContent) };
      const rect = item.getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    """, label=label)
    if isinstance(at, dict):
        raise RuntimeError(f"No “{label}” in the menu: {at['missing']}")
    click(session, at)


def blocks(session, note_id):
    return session.get(note_id)["blocks"]


def by_content(note, text):
    return next((block for block in note["blocks"] if block.get("content") == text), None)


def open_board(session, note_id, ready="page.limaCanvas"):
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": f"about:lima?note={note_id}"})
    state = session.content(f"""
      for (let i = 0; i < 80 && !({ready}); i++) await wait(100);
      await wait(300);
      return !!({ready});
    """)
    if state is not True:
        raise RuntimeError("The board didn't open")


def canvas(session, client, failures, results, shots):
    print("Canvas by hand")
    # Zen opens Search in the first empty tab (zen.urlbar.open-on-startup); close it first.
    session.chrome("""
      const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
      LimaSearchPanel.panelFor(window)?.close({ restoreFocus: false });
      return true;
    """)
    made = session.chrome('return await LimaBridge.request("notes.create", { title: "By hand", kind: "canvas" });')
    open_board(session, made["id"])
    hint = session.content("return !document.querySelector('.canvas-empty').hidden && document.querySelector('.canvas-empty').textContent;")
    check(hint and "Double-click" in hint, f"an empty canvas says how to start: {hint}", failures)
    if shots:
        Path(shots, "canvas-empty.png").write_bytes(base64.b64decode(session.send("WebDriver:TakeScreenshot", {"full": False})["value"]))

    # Double-click empty space and type: text, as canvas_add type text.
    click(session, screen(session, {"x": 200, "y": 120}), count=2)
    editing = session.content("await wait(200); return document.activeElement?.classList.contains('canvas-edit');")
    check(editing, "double-clicking empty space starts a text block with the cursor in it", failures)
    session.keys("Plan", ESCAPE)
    time.sleep(0.4)
    note = session.get(made["id"])
    text = by_content(note, "Plan")
    check(text and text["type"] == "text", f"typed text is saved: {[b.get('content') for b in note['blocks']]}", failures)

    # The S key and a click: a sticky note, yellow and 200×200, as canvas_add makes it.
    session.content("document.querySelector('.canvas-board').focus(); return true;")
    session.keys("s")
    click(session, screen(session, {"x": 160, "y": 400}))
    session.keys("Idea", (META, ENTER))
    time.sleep(0.4)
    # Insert → Shape, then type its label.
    session.content("document.querySelector('.canvas-board').focus(); return true;")
    session.content("document.querySelector('.canvas-menu-button').click(); return true;")
    menu_item(session, "Shape")
    session.keys("Ship", ENTER)
    time.sleep(0.4)
    note = session.get(made["id"])
    sticky, shape = by_content(note, "Idea"), by_content(note, "Ship")
    check(sticky and sticky["type"] == "sticky" and sticky.get("style", {}).get("color") == "yellow" and (sticky["width"], sticky["height"]) == (200, 200),
          f"a sticky note by hand is yellow and 200×200, like an app's: {sticky}", failures)
    check(shape and shape["type"] == "shape" and shape.get("style", {}).get("color") == "blue" and (shape["width"], shape["height"]) == (200, 112),
          f"a shape by hand is blue and 200×112, like an app's: {shape}", failures)
    twin = client.ok("canvas_create", title="Twin")["structuredContent"]["id"]
    added = client.ok("canvas_add", id=twin, items=[{"type": "sticky", "text": "Idea"}, {"type": "shape", "text": "Ship"}])["structuredContent"]["created"]
    check([(item["width"], item["height"]) for item in added] == [(200, 200), (200, 112)], f"canvas_add makes the same sizes: {added}", failures)

    # Drag from the sticky's edge dot to the shape: a connector.
    click(session, centre_of(session, sticky["id"]))
    drag(session, handle_of(session, sticky["id"], "e"), centre_of(session, shape["id"]))
    note = session.get(made["id"])
    check(any(c["from"] == sticky["id"] and c["to"] == shape["id"] for c in note["connections"]), f"dragging from an edge dot to a block connects them: {note['connections']}", failures)
    # From the shape's dot to empty space: a new connected shape there.
    click(session, centre_of(session, shape["id"]))
    far = screen(session, {"x": shape["x"] + shape["width"] + 200, "y": shape["y"] + shape["height"] / 2})
    drag(session, handle_of(session, shape["id"], "e"), far)
    session.keys("Launch", ENTER)
    time.sleep(0.4)
    note = session.get(made["id"])
    launch = by_content(note, "Launch")
    check(launch and launch["type"] == "shape" and any(c["from"] == shape["id"] and c["to"] == launch["id"] for c in note["connections"]),
          "dragging a dot to empty space makes a connected block there", failures)

    # A connector: click it, right-click → Add Label, Dashed; Delete with Undo in the toast.
    link = next(c for c in note["connections"] if c["from"] == sticky["id"])
    mid = session.content("""
      const line = document.querySelector(`.canvas-link[data-link="${args.id}"]`);
      const rect = line.getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    """, id=link["id"])
    click(session, mid, button=2)
    menu_item(session, "Add Label")
    session.keys("next", ENTER)
    time.sleep(0.4)
    click(session, mid, button=2)
    menu_item(session, "Dashed")
    time.sleep(0.4)
    note = session.get(made["id"])
    styled = next(c for c in note["connections"] if c["id"] == link["id"])
    check(styled.get("label") == "next" and styled.get("dashed") is True, f"a connector takes a label and dashes from its menu: {styled}", failures)
    click(session, mid)
    session.keys(BACKSPACE)
    time.sleep(0.5)
    gone = len(session.get(made["id"])["connections"])
    # The page's toast is the window's (LimaToast); its Undo reaches the board.
    undo = session.chrome("await new Promise(r => setTimeout(r, 100)); const b = document.querySelector('#lima-action-notice .lima-toast-undo'); b?.click(); return !!b;")
    session.send("Marionette:SetContext", {"value": "content"})
    if undo:
        time.sleep(0.5)
    back = len(session.get(made["id"])["connections"])
    check(gone == 1 and back == 2 and undo, f"deleting a connector shows Undo, which brings it back: {gone} → {back}", failures)

    # Right-click the sticky: colour, bigger and bold text, bring to front.
    click(session, centre_of(session, sticky["id"]), button=2)
    if shots:
        Path(shots, "canvas-menu.png").write_bytes(base64.b64decode(session.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
    menu_item(session, "Green")
    click(session, centre_of(session, sticky["id"]), button=2)
    menu_item(session, "Bigger text")
    click(session, centre_of(session, sticky["id"]), button=2)
    menu_item(session, "Bold")
    click(session, centre_of(session, shape["id"]))
    session.keys((META, ALT, "]"))
    time.sleep(0.5)
    note = session.get(made["id"])
    styled = next(b for b in note["blocks"] if b["id"] == sticky["id"])
    check(styled.get("style", {}).get("color") == "green" and styled["style"].get("fontSize") == 18 and styled["style"].get("bold") is True,
          f"the menu sets colour and text style, as canvas_update does: {styled.get('style')}", failures)
    top = max(b["z"] for b in note["blocks"])
    check(next(b for b in note["blocks"] if b["id"] == shape["id"])["z"] == top, "⌥⌘] brings a block to the front, as canvas_order does", failures)

    # Move by dragging, resize from the corner.
    before = next(b for b in session.get(made["id"])["blocks"] if b["id"] == text["id"])
    start = centre_of(session, text["id"])
    drag(session, start, [start[0] + 80, start[1] + 40])
    corner = session.content("""
      const rect = document.querySelector(`.block[data-id="${args.id}"] .resize`).getBoundingClientRect();
      return [rect.left + 3, rect.top + 3];
    """, id=shape["id"])
    drag(session, corner, [corner[0] + 64, corner[1] + 32])
    note = session.get(made["id"])
    moved = next(b for b in note["blocks"] if b["id"] == text["id"])
    grown = next(b for b in note["blocks"] if b["id"] == shape["id"])
    check(moved["x"] > before["x"] + 40 and moved["y"] > before["y"], f"dragging moves a block: {before['x']},{before['y']} → {moved['x']},{moved['y']}", failures)
    check(grown["width"] > 240, f"dragging the corner resizes: {grown['width']}", failures)

    # A drag box and ⇧-click select several; ⌘G groups them in a frame.
    session.content("page.limaCanvas.fit(); await wait(200); return true;")
    corner_a = screen(session, {"x": min(b["x"] for b in note["blocks"]) - 12, "y": min(b["y"] for b in note["blocks"]) - 12})
    corner_b = screen(session, {"x": max(b["x"] + b["width"] for b in note["blocks"]) + 12, "y": max(b["y"] + b["height"] for b in note["blocks"]) + 12})
    drag(session, corner_a, corner_b)
    boxed = session.content("return page.limaCanvas.selection().length;")
    click(session, centre_of(session, launch["id"]))
    at = centre_of(session, shape["id"])
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:PerformActions", {"actions": [
        {"type": "key", "id": "keyboard", "actions": [{"type": "keyDown", "value": SHIFT}, {"type": "pause"}, {"type": "pause"}, {"type": "pause"}, {"type": "keyUp", "value": SHIFT}]},
        {"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pause"}, {"type": "pointerMove", "origin": "viewport", "x": int(at[0]), "y": int(at[1])}, {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}, {"type": "pause"}]}]})
    session.send("WebDriver:ReleaseActions", {})
    shifted = session.content("await wait(100); return page.limaCanvas.selection().length;")
    check(boxed == 4 and shifted == 2, f"a drag box selects everything it touches ({boxed}), ⇧-click adds to a selection ({shifted})", failures)
    session.keys((META, "g"))
    time.sleep(0.5)
    note = session.get(made["id"])
    frames = [b for b in note["blocks"] if b["type"] == "frame"]
    check(len(frames) == 1 and sum(1 for b in note["blocks"] if b.get("groupID") == frames[0]["id"]) == 2, "⌘G groups the selection in a frame", failures)

    # Copy and paste; Delete and ⌘Z.
    click(session, centre_of(session, text["id"]))
    session.keys((META, "c"), (META, "v"))
    time.sleep(0.6)
    pasted = sum(1 for b in session.get(made["id"])["blocks"] if b.get("content") == "Plan")
    session.keys(BACKSPACE)
    time.sleep(0.4)
    after_delete = sum(1 for b in session.get(made["id"])["blocks"] if b.get("content") == "Plan")
    session.keys((META, "z"))
    time.sleep(0.5)
    after_undo = sum(1 for b in session.get(made["id"])["blocks"] if b.get("content") == "Plan")
    check((pasted, after_delete, after_undo) == (2, 1, 2), f"⌘C ⌘V copies, ⌫ deletes, ⌘Z brings it back: {(pasted, after_delete, after_undo)}", failures)

    # Paste an address from the system clipboard; drop a tab, a note and a picture.
    session.chrome('Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("https://example.com/page"); return true;')
    click(session, session.content("const r = document.querySelector('.canvas-board').getBoundingClientRect(); return [r.right - 12, r.bottom - 12];"))
    session.keys((META, "v"))
    time.sleep(0.6)
    recipe = session.chrome('return await LimaBridge.request("notes.create", { title: "Recipe ideas", markdown: "Soup" });')
    dropped = session.content("""
      const board = document.querySelector(".canvas-board");
      const rect = board.getBoundingClientRect();
      const drop = (data, files = []) => {
        const transfer = new DataTransfer();
        for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
        for (const file of files) transfer.items.add(file);
        board.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 300, clientY: rect.top + 300 }));
        board.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 300, clientY: rect.top + 300 }));
      };
      drop({ "text/x-moz-url": "https://example.org/tab\\nA tab from the sidebar", "text/uri-list": "https://example.org/tab" });
      await wait(500);
      drop({ "text/lima-note": args.note });
      await wait(500);
      const bytes = Uint8Array.from(atob(args.png), c => c.charCodeAt(0));
      drop({}, [new File([bytes], "Swatch.png", { type: "image/png" })]);
      await wait(1200);
      return true;
    """, note=recipe["id"], png=PNG)
    note = session.get(made["id"])
    contents = [b.get("content") for b in note["blocks"]]
    image = next((b for b in note["blocks"] if b["type"] == "image"), None)
    check("<https://example.com/page>" in contents, f"pasting an address adds a link: {contents}", failures)
    check("[A tab from the sidebar](https://example.org/tab)\n\nexample.org" in contents, f"dropping a tab adds a link with its title: {contents}", failures)
    check("[[Recipe ideas]]" in contents, f"dropping a note from the Notebook links to it: {contents}", failures)
    check(dropped and image and image["width"] == 48 and image.get("style", {}).get("alt") == "Swatch", f"dropping a picture adds an image, sized as canvas_add sizes it: {image}", failures)

    # Pinch and scroll; ⇧F10 opens the menu without a mouse.
    zoom = session.content("""
      const board = document.querySelector(".canvas-board");
      const rect = board.getBoundingClientRect();
      const before = page.limaCanvas.view;
      board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -40, clientX: rect.left + 200, clientY: rect.top + 200 }));
      board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 30, deltaY: 50, clientX: rect.left + 200, clientY: rect.top + 200 }));
      const after = page.limaCanvas.view;
      return { zoomed: after.zoom > before.zoom, panned: after.y !== before.y };
    """)
    check(zoom["zoomed"] and zoom["panned"], f"a pinch zooms and two fingers pan: {zoom}", failures)
    session.content("page.limaCanvas.select([]); document.querySelector('.canvas-board').focus(); return true;")
    session.keys((SHIFT, F10))
    menu = session.content("await wait(150); return { open: !!document.querySelector('.canvas-menu'), focused: !!document.activeElement?.closest('.canvas-menu') };")
    session.keys(ARROW_DOWN, ENTER)
    session.content("for (let i = 0; i < 30 && !document.activeElement?.classList.contains('canvas-edit'); i++) await wait(50); return true;")
    session.keys("Keys only", ESCAPE)
    time.sleep(0.5)
    note = session.get(made["id"])
    keyboard = by_content(note, "Keys only")
    check(menu["open"] and menu["focused"] and keyboard and keyboard["type"] == "sticky", f"⇧F10 opens the menu, and the arrow keys and Return use it: {menu}, {keyboard and keyboard['type']}", failures)

    # Arrange: the menu's Grid lays out what an app's canvas_arrange would.
    arranged = session.chrome('return await LimaBridge.request("notes.canvasArrange", { id: args.id, layout: "grid" });', id=made["id"])
    session.content("page.limaCanvas.select([]); return true;")
    session.content("document.querySelectorAll('.canvas-menu-button')[1].click(); return true;")
    menu_item(session, "Grid")
    time.sleep(0.6)
    note = session.get(made["id"])
    expected = {edit["moveBlock"]["id"]: (edit["moveBlock"]["x"], edit["moveBlock"]["y"]) for edit in arranged}
    got = {b["id"]: (b["x"], b["y"]) for b in note["blocks"] if b["id"] in expected}
    check(expected and got == expected, f"Arrange → Grid puts blocks where canvas_arrange would: {len(expected)} moves", failures)
    check(not search_open(session), "no key on a canvas opens Lima Search", failures)
    results["canvas"] = {"blocks": len(note["blocks"]), "connections": len(note["connections"]), "boxed": boxed}
    if shots:
        session.content("page.limaCanvas.fit(); await wait(200); return true;")
        Path(shots, "canvas-by-hand.png").write_bytes(base64.b64decode(session.send("WebDriver:TakeScreenshot", {"full": False})["value"]))


def research(session, failures, results, shots):
    print("Research board by hand")
    board = session.chrome('return await LimaBridge.request("research.create", { title: "Sofas" });')
    open_board(session, board["id"], "document.querySelector('.research-wrap')")
    before = len(session.get(board["id"])["blocks"])
    # Double-click empty space: a note card there, ready to edit.
    spot = session.content("const r = document.querySelector('.research-wrap').getBoundingClientRect(); return [Math.min(innerWidth - 300, r.left + r.width * 0.5), Math.min(innerHeight - 120, r.top + 380)];")
    click(session, spot, count=2)
    session.content("for (let i = 0; i < 20 && !document.querySelector('.research-edit'); i++) await wait(50); return true;")
    session.keys((META, "a"), "Seat depth", ENTER)
    time.sleep(0.5)
    note = session.get(board["id"])
    cards = [json.loads(b["content"]) for b in note["blocks"] if b["type"] == "card"]
    check(len(note["blocks"]) == before + 1 and any(card["title"] == "Seat depth" for card in cards), f"double-clicking a board adds a card where you click: {[c['title'] for c in cards]}", failures)
    # Paste an address: a source card.
    session.chrome('Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("https://example.com/review"); return true;')
    session.content("document.querySelector('.research-wrap').focus(); return true;")
    left = session.content("const r = document.querySelector('.research-wrap').getBoundingClientRect(); return [r.left + 60, r.top + 140];")
    pointer(session, [("move", *left)])
    session.keys((META, "v"))
    time.sleep(0.7)
    note = session.get(board["id"])
    cards = {b["id"]: json.loads(b["content"]) for b in note["blocks"] if b["type"] == "card"}
    source = next((id for id, card in cards.items() if card["kind"] == "source" and card.get("url") == "https://example.com/review"), None)
    seat = next(id for id, card in cards.items() if card["title"] == "Seat depth")
    check(source, f"pasting an address adds a source card: {list(cards.values())}", failures)
    # Drag from a card's dot to another: connected, as research.connect (canvas_add connector).
    if source:
        handle = session.content("""
          const rect = document.querySelector(`.research-card[data-id="${args.id}"] .connect-handle`).getBoundingClientRect();
          return [rect.left + rect.width / 2, rect.top + rect.height / 2];
        """, id=source)
        target = session.content("""
          const rect = document.querySelector(`.research-card[data-id="${args.id}"]`).getBoundingClientRect();
          return [Math.min(innerWidth - 20, rect.left + 24), Math.min(innerHeight - 20, rect.top + 16)];
        """, id=seat)
        pointer(session, [("move", *handle), ("pause", 200), ("down", 0), ("move", handle[0] + 10, handle[1], 50), ("move", *target, 200), ("up", 0)])
        time.sleep(0.6)
    note = session.get(board["id"])
    check(any(c["from"] == source and c["to"] == seat for c in note["connections"]), f"dragging a card's dot to another card connects them: {note['connections']}", failures)
    # Right-click the connector → Delete; Undo in the toast.
    if note["connections"]:
        link = note["connections"][0]["id"]
        mid = session.content("""
          const path = document.querySelector(`.research-link[data-link="${args.id}"]`);
          const length = path.getTotalLength(), point = path.getPointAtLength(length / 2);
          const rect = document.querySelector(".research-surface").getBoundingClientRect();
          const scale = rect.width / document.querySelector(".research-surface").offsetWidth || 1;
          return [rect.left + point.x * scale, rect.top + point.y * scale];
        """, id=link)
        click(session, mid, button=2)
        menu_item(session, "Delete Connector")
        time.sleep(0.5)
        removed = len(session.get(board["id"])["connections"])
        undo = session.chrome("await new Promise(r => setTimeout(r, 100)); const b = document.querySelector('#lima-action-notice .lima-toast-undo'); b?.click(); return !!b;")
        session.send("Marionette:SetContext", {"value": "content"})
        if undo:
            time.sleep(0.5)
        check(removed == 0 and len(session.get(board["id"])["connections"]) == 1, "a board's connector can be deleted from its menu, and Undo brings it back", failures)
    if shots:
        session.send("Marionette:SetContext", {"value": "content"})
        Path(shots, "research-by-hand.png").write_bytes(base64.b64decode(session.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
    check(not search_open(session), "no key on a board opens Lima Search", failures)
    results["research"] = {"cards": len(session.get(board["id"])["blocks"])}


def notebook(session, failures, results):
    print("Notebook")
    session.send("Marionette:SetContext", {"value": "content"})
    session.send("WebDriver:Navigate", {"url": "about:lima?view=notes"})
    buttons = session.content("""
      for (let i = 0; i < 60 && !document.querySelector('.bar button'); i++) await wait(100);
      return [...document.querySelectorAll('.bar button')].map(button => button.textContent.trim());
    """)
    results["notebook_buttons"] = buttons
    check({"New Note", "New Canvas", "New Board"} <= set(buttons), f"the Notebook makes a note, a canvas or a research board in one click: {buttons}", failures)
    # One click on New Board makes a research board, as canvas_create kind research does.
    boards = lambda: sum(1 for entry in session.chrome('return await LimaBridge.request("notes.list", {});') if "research" in (entry.get("tags") or []))
    before = boards()
    at = session.content("""
      const button = [...document.querySelectorAll('.bar button')].find(node => node.textContent.trim() === 'New Board');
      const rect = button.getBoundingClientRect();
      return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    """)
    click(session, at)
    made = wait_for(lambda: boards() > before, timeout=6)
    check(made, "New Board makes a research board", failures)


def main(app, shots=None):
    failures, results = [], {}
    if shots:
        Path(shots).mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lima-canvas-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            session = Session(lima)
            assert session.chrome('return await LimaBridge.request("mcp.external", { enabled: true });') is True
            client = Client(lima)
            for step in (lambda s, f, r: canvas(s, client, f, r, shots), lambda s, f, r: research(s, f, r, shots), notebook):
                try:
                    step(session, failures, results)
                except Exception as error:
                    failures.append(f"step: {error}")
                    print(f"  FAIL {error}"); traceback.print_exc()
            client.close()
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    print(json.dumps(results, indent=1, ensure_ascii=False)[:3000])
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed")
    print("Canvases and research boards by hand: everything an app can do, a person can, with the same result.")


if __name__ == "__main__":
    arguments = sys.argv[1:]
    main(Path(arguments[0]).resolve(), arguments[1] if len(arguments) > 1 else None)
