#!/usr/bin/env python3
"""Action replay: plays each recorded sidebar sequence in
browser/tests/fixtures/action-replay/ in packaged Lima (E11).

For every recording, in a fresh Space with the recording's tabs open
(https://example.com/lima-replay/<name>, never loaded), each step runs the
way the sidebar runs it: a tab group, a Zen folder, moving a tab into a
folder, pinning, a split view, Clear All (LimaTabCleanup.clear) and its Undo.
After each step the active Space is read back (LimaActionRecorder.snapshot)
and compared with:

- the action model (ui/action-replay.sys.mjs), so a change in what an
  action does fails here;
- the recording's own `expect` snapshots, when it has them.

The recorder runs alongside and must name every step the same way, so a
sequence recorded by hand plays back as recorded. `--record` writes the
observed snapshots into each recording's `expect`.

    python3 browser/tests/action_replay.py build/Lima.app [--record]
"""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima, run_script

RECORDINGS = Path(__file__).resolve().parent / "fixtures" / "action-replay"

REPLAY = r"""
const done = arguments[arguments.length - 1];
const recording = arguments[0];
const wait = async (test, ms = 10000) => { const start = Date.now(); while (Date.now() - start < ms) { const value = await test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); } return null; };
const pause = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const { LimaActionRecorder, snapshot } = ChromeUtils.importESModule("resource://lima/LimaActionRecorder.sys.mjs");
  const { compareSnapshots, expectedStates, urlFor } = ChromeUtils.importESModule("resource://lima/ui/action-replay.sys.mjs");
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { LimaZen } = ChromeUtils.importESModule("resource://lima/LimaZenAdapter.sys.mjs");
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  await wait(() => win.document.querySelector(".lima-tabs-bar-clear"));
  await win.gZenWorkspaces.promiseInitialized;
  // A fresh Space for this recording, so earlier ones don't interfere.
  const space = await win.gZenWorkspaces.createAndSaveWorkspace(`Replay ${Date.now()}`, undefined, false);
  await win.gZenWorkspaces.changeWorkspace(space);
  await pause(400);
  const tabs = {};
  for (const name of recording.tabs) {
    const tab = win.gBrowser.addTab(urlFor(name), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      createLazyBrowser: true, inBackground: true });
    tab.setAttribute("zen-workspace-id", space.uuid);
    tabs[name] = tab;
  }
  win.gBrowser.selectedTab = tabs[recording.selected ?? recording.tabs[0]];
  await pause(300);
  // Tabs the new Space opened on its own (an empty tab) aren't the recording's.
  const recorder = LimaActionRecorder.start(win, { name: recording.name });
  const expected = expectedStates(recording);
  const results = [];
  let cleared = null;
  const folderNamed = label => [...win.document.querySelectorAll("zen-folder")].find(folder => folder.label === label);
  for (const [index, step] of recording.steps.entries()) {
    const list = (step.tabs ?? []).map(name => tabs[name]);
    switch (step.action) {
      case "group": win.gBrowser.addTabGroup(list, { label: step.name, insertBefore: list[0] }); break;
      case "folder": win.gZenFolders.createFolder(list, { label: step.name, workspaceId: space.uuid }); break;
      case "moveToFolder": {
        const tab = tabs[step.tab];
        if (!tab.pinned) win.gBrowser.pinTab(tab);
        win.gBrowser.moveTabToGroup(tab, folderNamed(step.folder));
        break;
      }
      case "pin": win.gBrowser.pinTab(tabs[step.tab]); break;
      case "unpin": win.gBrowser.unpinTab(tabs[step.tab]); break;
      case "split": win.gZenViewSplitter.splitTabs(list); break;
      case "clearAll": cleared = await LimaTabCleanup.clear(win); break;
      case "undo": {
        const result = await LimaTabCleanup.undo(win, cleared.id);
        // Undo opens new tabs for the cleared ones: follow them by address.
        await pause(600);
        for (const tab of win.gBrowser.tabs) {
          const name = Object.keys(tabs).find(key => urlFor(key) === (tab.linkedBrowser.currentURI?.spec || tab.getAttribute("label")));
          if (name && (tabs[name].closing || !tabs[name].isConnected)) tabs[name] = tab;
        }
        for (const [name, tab] of Object.entries(tabs)) {
          if (!tab.isConnected || tab.closing) {
            const found = [...win.gBrowser.tabs].find(other => !other.closing && LimaZen.inActiveSpace(win, other) &&
              (other.linkedBrowser.currentURI?.spec === urlFor(name) || other._lazyTabURL === urlFor(name) || other.getAttribute("image") === name));
            if (found) tabs[name] = found;
          }
        }
        results.push({ undoRestored: result?.restored ?? null });
        break;
      }
    }
    await pause(900);
    const actual = snapshot(win);
    results.push({ step: index + 1, action: step.action, actual, differences: compareSnapshots(expected[index], actual),
      recorded: recording.expect ? compareSnapshots(recording.expect[index], actual) : [] });
  }
  await recorder.flush();
  const made = LimaActionRecorder.stop();
  // Leave nothing behind for the next recording.
  for (const tab of [...win.gBrowser.tabs]) if (tab.getAttribute("zen-workspace-id") === space.uuid && !tab.closing) win.gBrowser.removeTab(tab, { animate: false });
  done({ results, recordedSteps: made.steps, recordedExpect: made.expect });
})().catch(error => done({ error: String(error) + error.stack }));
"""


def main(app, record=False):
    recordings = sorted(RECORDINGS.glob("*.json"))
    problems = []
    with tempfile.TemporaryDirectory(prefix="lima-action-replay-", dir="/tmp") as folder:
        lima = Lima(app, Path(folder))
        try:
            lima.start()
            for path in recordings:
                recording = json.loads(path.read_text())
                result = run_script(lima.send, "chrome", REPLAY, [recording])
                if "error" in result:
                    problems.append(f"{path.name}: {result['error']}")
                    continue
                steps = [item for item in result["results"] if "step" in item]
                for item in steps:
                    print(f"{path.name} step {item['step']} {item['action']}: {item['actual']}")
                    for line in item["differences"]:
                        problems.append(f"{path.name} step {item['step']} ({item['action']}) differs from the model: {line}")
                    for line in item["recorded"]:
                        problems.append(f"{path.name} step {item['step']} ({item['action']}) differs from the recording: {line}")
                named = [step["action"] for step in result["recordedSteps"]]
                wanted = [step["action"] for step in recording["steps"]]
                if named != wanted:
                    problems.append(f"{path.name}: the recorder named {named}, the recording has {wanted}")
                if record and not any(item["differences"] for item in steps):
                    recording["expect"] = [item["actual"] for item in steps]
                    path.write_text(json.dumps(recording, indent=2) + "\n")
            lima.quit()
        finally:
            try:
                lima.shut_down()
            except Exception:  # noqa: BLE001
                pass
    if problems:
        print("\n".join(["FAIL"] + problems))
        return 1
    print(f"OK: {len(recordings)} recorded sidebar sequences replayed")
    return 0


if __name__ == "__main__":
    arguments = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
    sys.exit(main(Path(arguments[0] if arguments else "build/Lima.app"), record="--record" in sys.argv))
