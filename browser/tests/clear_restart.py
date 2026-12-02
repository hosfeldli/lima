#!/usr/bin/env python3
"""Check Clear All recovery after a browser restart using an isolated profile."""
import json
from pathlib import Path
import sys
import tempfile

from lima_fixture import Lima


COMMON = r"""
const done = arguments[arguments.length - 1];
const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const add = (win, name, userContextId = 0) => {
  const url = "https://example.com/lima-clear-test/" + name;
  const tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    createLazyBrowser: true, inBackground: true, userContextId });
  tab.setAttribute("zen-workspace-id", win.gZenWorkspaces.activeWorkspace);
  return tab;
};
const active = tab => tab.isConnected && !tab.closing;
async function ready(win) {
  for (let tries = 0; tries < 80 && !win.document.querySelector(".lima-tabs-bar-clear"); tries++) await wait(100);
  await win.gZenWorkspaces.promiseInitialized;
}
const run = action => ready(window).then(action).then(done, error => done({ error: String(error), stack: error.stack }));
"""

CLEAR = COMMON + r"""
run(async () => {
  const [first, second] = [add(window, "first", 1), add(window, "second", 2)];
  const saved = add(window, "saved");
  gBrowser.pinTab(saved);
  const group = gBrowser.addTabGroup([first, second], { label: "Recovered group", color: "blue", insertBefore: first });
  group.collapsed = true;
  const result = await LimaTabCleanup.clear(window);
  const records = await LimaBridge.request("browsing.list", { groupId: result.id });
  if (active(first) || active(second) || !active(saved) || records.filter(entry => entry.reason === "clear").length < 2) {
    throw new Error("The temporary group and pinned tab did not clear as expected.");
  }
  const privateWin = OpenBrowserWindow({ private: true });
  await ready(privateWin);
  const privateTab = add(privateWin, "private");
  const privateResult = await LimaTabCleanup.clear(privateWin);
  const privateRecords = await LimaBridge.request("browsing.list", { groupId: privateResult.id });
  const privateUndo = await LimaTabCleanup.undo(privateWin, privateResult.id);
  privateWin.close();
  return { batch: result.id, privateRecovery: privateResult.closed === 1 && privateUndo.restored === 1 && !privateRecords.length };
});
"""

RESTORE = COMMON + r"""
run(async () => {
  const batch = (await LimaBridge.request("browsing.list", { limit: 500 })).find(entry => entry.reason === "clear" &&
    entry.url.endsWith("/lima-clear-test/first"))?.groupId;
  const result = await LimaTabCleanup.restoreCleared(window, batch);
  const group = [...document.querySelectorAll("tab-group")].find(item => item.label === "Recovered group");
  const members = [...(group?.tabs ?? [])].map(tab => [tabURL(tab).split("/").at(-1), Number(tab.getAttribute("usercontextid"))]);
  return { batch, restored: result.restored, collapsed: group?.collapsed, color: group?.color, members };
});
"""


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-clear-qa-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        try:
            lima.start()
            cleared = lima.run(CLEAR)
            if not cleared.get("privateRecovery"):
                raise RuntimeError(f"Clear All failed: {cleared}")
            lima.quit()
            lima.start()
            restored = lima.run(RESTORE)
            if (restored.get("batch") != cleared["batch"] or restored.get("restored", 0) < 2
                    or restored.get("members") != [["first", 1], ["second", 2]]
                    or restored.get("color") != "blue" or restored.get("collapsed") is not True):
                raise RuntimeError(f"Clear All restart recovery failed: {restored}")
            print(json.dumps({"cleared": cleared, "restored": restored}, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-8000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
