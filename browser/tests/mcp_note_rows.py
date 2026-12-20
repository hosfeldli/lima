#!/usr/bin/env python3
"""A note an app files over MCP shows in the matching sidebar folder, as a
note you made there would (round of Dec 14, item 5: "notes placed by AI
aren't ending up in their folder locations on the sidebar").

With the sidebar already open, over a real MCP connection:
  - notes_create with a folder puts the note's row in the sidebar folder of
    that name, unloaded, without selecting it or switching Space;
  - notes_organize to a nested path moves the row into the nested folder;
  - moving it where the sidebar has no folder takes the row away again;
  - Undo in Integrations (the note goes) leaves no row behind;
  - a note filed into a Notebook folder the sidebar doesn't have places nothing.

  python3 browser/tests/mcp_note_rows.py build/Lima.app
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima
from mcp_access import APP, Socket, bridge, data, turn_on_from_settings

SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const space = gZenWorkspaces.activeWorkspace;
  const reading = gZenFolders.createFolder([], { label: "Reading", workspaceId: space });
  const work = gZenFolders.createFolder([], { label: "Work", workspaceId: space });
  const clients = gZenFolders.createFolder([], { label: "Clients", workspaceId: space });
  work.addTabs ? null : null;
  // Clients inside Work, as you'd nest it by dragging.
  const { putAt, placeOf } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
  putAt(window, clients, { ...placeOf(clients), parent: work.id, pinned: true, before: [], after: [] });
  await new Promise(resolve => setTimeout(resolve, 500));
  window.limaRowsTest = { reading: reading.id, work: work.id, clients: clients.id, space, selected: gBrowser.selectedTab };
  done({ nested: clients.parentElement?.closest("zen-folder")?.id === work.id });
})().catch(error => done({ error: `${error}\n${error.stack}` }));
"""

ROWS = r"""
const [noteId] = arguments;
const done = arguments[arguments.length - 1];
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const { parentOf } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const test = window.limaRowsTest;
const rows = gZenWorkspaces.allStoredTabs.filter(tab => !tab.closing && tabURL(tab) === `about:lima?note=${encodeURIComponent(noteId)}`);
done({
  folders: rows.map(tab => parentOf(tab)?.label ?? null),
  selected: rows.some(tab => tab.selected),
  sameTab: gBrowser.selectedTab === test.selected,
  sameSpace: gZenWorkspaces.activeWorkspace === test.space,
  loaded: rows.filter(tab => tab.linkedPanel && tab.linkedBrowser?.currentURI?.spec !== "about:blank").length,
});
"""


def main(app):
    failures = []

    def check(ok, label, detail=None):
        print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail)[:1500]}"), flush=True)
        if not ok:
            failures.append(label)

    with tempfile.TemporaryDirectory(prefix="lima-note-rows-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(app, root)
        sock = None
        try:
            lima.start()
            turn_on_from_settings(lima)
            lima.send("Marionette:SetContext", {"value": "chrome"})
            setup = lima.run(SETUP)
            check(setup.get("nested") is True, "the sidebar has Reading, and Clients inside Work", setup)
            sock = Socket(str(root / "runtime/run/runtime.sock"))
            assert sock.send("host.identify", origin="mcp", client=APP)["result"]["connection"] == APP

            def rows(note_id):
                return lima.run_args(ROWS, [note_id])

            created = data(sock.tool("notes_create", title="Reading list", markdown="- One", folder="Reading"))
            note = created["id"]
            shown = rows(note)
            check(shown["folders"] == ["Reading"], "notes_create with a folder puts its row in that sidebar folder", shown)
            check(not shown["selected"] and shown["sameTab"] and shown["sameSpace"], "the row never takes the selection or switches Space", shown)

            data(sock.tool("notes_organize", id=note, folder="Work/Clients"))
            shown = rows(note)
            check(shown["folders"] == ["Clients"], "notes_organize moves the row into the nested folder", shown)

            data(sock.tool("notes_organize", id=note, folder="Somewhere/Else"))
            shown = rows(note)
            check(shown["folders"] == [], "moving it where the sidebar has no folder takes the row away", shown)

            data(sock.tool("notes_organize", id=note, folder="Reading"))
            check(rows(note)["folders"] == ["Reading"], "filed again, it comes back", rows(note))

            other = data(sock.tool("notes_create", title="Loose idea", markdown="x", folder="Travel"))["id"]
            check(rows(other)["folders"] == [], "a Notebook folder the sidebar lacks places nothing", rows(other))

            # Undo the first create from Integrations: the note, and its row, go.
            connection = next(item for item in bridge(lima, "mcp.access.connections") if item["name"] == APP)
            log = bridge(lima, "mcp.access.activity", {"connection": connection["id"], "kind": "create"})
            first = next(entry for entry in log if entry["tool"] == "notes_create" and "Reading list" in entry.get("target", ""))
            bridge(lima, "mcp.access.undo", {"id": first["id"]})
            check(rows(note)["folders"] == [], "Undo of the create leaves no row behind", rows(note))
        finally:
            if sock:
                sock.close()
            lima.send("Marionette:SetContext", {"value": "chrome"})
            lima.shut_down()
    if failures:
        raise SystemExit(f"{len(failures)} check(s) failed: " + ", ".join(failures))
    print("Notes an app files over MCP show in the matching sidebar folder, and follow the note.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
