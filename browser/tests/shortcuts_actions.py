#!/usr/bin/env python3
"""Apple Shortcuts actions run through Lima's helper like a Shortcut would.

Checks the packaged helper carries the App Intents metadata Shortcuts reads
(ten actions, Lima's name and icon), then runs each action through
`lima-helper.app/.../lima-host shortcut`, the same code path the App Intents
use (runtime origin `shortcuts`), against a running Lima: open an address,
list and open a folder, save a note, find it, add to it and open it, save the page, Clean Up,
Clear All and run an automation. Running a real Shortcut needs a person
(Shortcuts.app has to import it); see docs/roadmap/roadmap-status.md.

    python3 browser/tests/shortcuts_actions.py build/Lima.app
"""
import json
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

from lima_fixture import Lima

SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  await gZenWorkspaces.promiseInitialized;
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const tabs = ["about:blank#a", "about:blank#b"].map(url => gBrowser.addTab(url, { triggeringPrincipal: principal }));
  const folder = gZenFolders.createFolder(tabs, { label: "Reading Pile" });
  folder.collapsed = true;
  for (const url of ["about:blank#t1", "about:blank#t2", "about:blank#t3"]) gBrowser.addTab(url, { triggeringPrincipal: principal });
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  const now = Date.now();
  await LimaBridge.request("automation.save", { automation: { id: "shortcut-test", title: "Open Example", trigger: { kind: "command" },
    enabled: true, createdAt: now, updatedAt: now, steps: [{ id: "s1", type: "openURLs", urls: ["https://example.org/automation"] }] } });
  const { LimaAutomations } = ChromeUtils.importESModule("resource://lima/LimaAutomations.sys.mjs");
  await LimaAutomations.sync?.();
  return { folder: folder.label };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

STATE = r"""
const done = arguments[arguments.length - 1];
(async () => {
  // Let new tabs commit their address (or their error page) first.
  const url = tab => tab.linkedBrowser.currentURI.spec;
  for (let i = 0; i < 50 && gBrowser.tabs.some(tab => url(tab) === "about:blank" && tab.linkedBrowser.webProgress?.isLoadingDocument); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const folder = [...document.querySelectorAll("zen-folder")].find(node => node.label === "Reading Pile");
  return { selected: url(gBrowser.selectedTab), urls: gBrowser.tabs.map(url), folderOpen: folder ? !folder.collapsed : null };
})().then(done, error => done({ error: String(error) }));
"""


def main(app):
    helper = app / "Contents/MacOS/lima-helper.app"
    problems = []
    info = plistlib.loads((helper / "Contents/Info.plist").read_bytes())
    if info.get("CFBundleDisplayName") != "Lima" or not (helper / "Contents/Resources/lima.icns").exists():
        problems.append(f"the helper should carry Lima's name and icon: {info}")
    metadata = helper / "Contents/Resources/Metadata.appintents/extract.actionsdata"
    actions = sorted(json.loads(metadata.read_text())["actions"]) if metadata.exists() else []
    expected = ["AppendToNoteIntent", "CleanUpTabsIntent", "ClearAllTabsIntent", "FindNotesIntent", "NewNoteIntent", "OpenAddressIntent", "OpenFolderIntent",
                "RunAutomationIntent", "SavePageIntent", "SearchNotesIntent"]
    if actions != expected:
        problems.append(f"App Intents metadata: {actions}")
    verify = subprocess.run(["codesign", "--verify", "--strict", str(helper)], capture_output=True, text=True)
    if verify.returncode:
        problems.append(f"the helper's signature: {verify.stderr}")

    with tempfile.TemporaryDirectory(prefix="lima-shortcuts-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            setup = lima.run(SETUP)
            if setup.get("error"):
                raise RuntimeError(setup["error"])

            def shortcut(action, values=None):
                command = [helper / "Contents/MacOS/lima-host", "shortcut", action] + ([json.dumps(values)] if values else [])
                done = subprocess.run(command, env=lima.environment, capture_output=True, text=True, timeout=60)
                return done.returncode, (done.stdout or done.stderr).strip()

            results = {}
            results["openURL"] = shortcut("openURL", {"url": "https://example.com/from-shortcut"})
            results["folders"] = shortcut("folders")
            results["openFolder"] = shortcut("openFolder", {"name": "reading"})
            state = lima.run(STATE)
            results["newNote"] = shortcut("newNote", {"text": "Shortcut note body\nwith a second line", "title": "From Shortcuts"})
            results["searchNotes"] = shortcut("searchNotes", {"query": "Shortcut note body"})
            results["findNotes"] = shortcut("notes", {"query": "From Shortcuts"})
            note_id = results["findNotes"][1].split("\t")[0] if "\t" in results["findNotes"][1] else ""
            results["appendNote"] = shortcut("appendNote", {"id": note_id, "text": "Added by a Shortcut"})
            results["openNote"] = shortcut("openNote", {"id": note_id})
            opened = lima.run(STATE)
            results["automations"] = shortcut("automations")
            results["runAutomation"] = shortcut("runAutomation", {"name": "open example"})
            results["savePage"] = shortcut("savePage")
            results["cleanup"] = shortcut("cleanup")
            results["clearAll"] = shortcut("clearAll")
            results["unknown"] = shortcut("eraseDisk")
            after = lima.run(STATE)
            # The same command with the mcp origin's helper call is refused.
            refused = subprocess.run([app / "Contents/MacOS/lima-host", "call", "shortcuts.run", '{"action":"newNote","text":"x"}'],
                                     env=lima.environment, capture_output=True, text=True, timeout=60)

            print(json.dumps({"results": results, "state": state, "after": after}, indent=1))
            if results["openURL"][0] or "https://example.com/from-shortcut" not in state["urls"]:
                problems.append(f"openURL: {results['openURL']}")
            if results["folders"][0] or "Reading Pile" not in results["folders"][1]:
                problems.append(f"folders: {results['folders']}")
            if results["openFolder"][0] or not state["folderOpen"] or state["selected"] != "about:blank#a":
                problems.append(f"openFolder: {results['openFolder']} {state}")
            if results["newNote"][0] or "From Shortcuts" not in results["newNote"][1]:
                problems.append(f"newNote: {results['newNote']}")
            if results["searchNotes"][0] or "# From Shortcuts" not in results["searchNotes"][1]:
                problems.append(f"searchNotes: {results['searchNotes']}")
            if results["findNotes"][0] or not note_id or "From Shortcuts" not in results["findNotes"][1]:
                problems.append(f"findNotes: {results['findNotes']}")
            if results["appendNote"][0] or "Added to “From Shortcuts”" not in results["appendNote"][1]:
                problems.append(f"appendNote: {results['appendNote']}")
            if results["openNote"][0] or opened["selected"] != f"about:lima?note={note_id}":
                problems.append(f"openNote: {results['openNote']} {opened['selected']}")
            if results["automations"][0] or "Open Example" not in results["automations"][1]:
                problems.append(f"automations: {results['automations']}")
            if results["runAutomation"][0] or "https://example.org/automation" not in after["urls"] and "https://example.org/automation" not in json.dumps(after):
                problems.append(f"runAutomation: {results['runAutomation']}")
            for action in ("savePage", "cleanup", "clearAll"):
                if results[action][0]:
                    problems.append(f"{action}: {results[action]}")
            if not results["unknown"][0]:
                problems.append("an unknown action should fail")
            if refused.returncode == 0:
                problems.append("a connected app (mcp origin) must not run Shortcuts actions")
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()
    if problems:
        raise RuntimeError("\n".join(problems))
    print("Shortcuts: the helper carries 10 actions with Lima's name and icon, and each ran in Lima through the shortcuts origin.")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
