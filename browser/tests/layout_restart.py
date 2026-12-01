#!/usr/bin/env python3
"""The review before workspaces move, across real headless restarts: quitting
during the review, Lima stopping part-way through a move, and a second window.

    python3 browser/tests/layout_restart.py build/Lima.app

Uses a temporary profile and runtime with made-up workspaces.
"""
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from source_smoke import marionette, run_script  # noqa: E402

COMMON = r"""
const done = arguments[arguments.length - 1];
const { LimaSpaces } = ChromeUtils.importESModule("resource://lima/LimaSpaces.sys.mjs");
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { putAt } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const wait = ms => new Promise(resolve => window.setTimeout(resolve, ms));
const NAMES = ["Alone", "First", "Second", "Mixed in"];
const folders = (name, win = window) => [...win.document.querySelectorAll("zen-folder")].filter(folder => folder.label === name);
const home = () => gZenWorkspaces.getWorkspaces().find(space => space.uuid !== LimaSpaces.aiSpace(window)).uuid;
const where = (win = window) => Object.fromEntries([...NAMES, "All workspaces", "Personal", "Empty"].map(name => [name, folders(name, win).map(folder =>
  `${folder.closest("zen-workspace")?.id === LimaSpaces.aiSpace(window) ? "Workspaces" : "Browse"}/${folder.group?.isZenFolder ? folder.group.label : ""}`).join(" and ")]));
const state = async () => ({ where: where(), review: Services.prefs.getStringPref("lima.spaces.review", ""),
  pages: [...gBrowser.tabs].filter(tab => !tab.closing && tabURL(tab) === "about:lima?view=layout").length,
  spaces: gZenWorkspaces.getWorkspaces().length, planned: LimaSpaces.plan(window).map(item => item.label),
  records: await Promise.all((await IOUtils.getChildren(PathUtils.profileDir)).filter(path => /lima-spaces-backup-[0-9]+[.]json$/.test(path)).map(path => IOUtils.readJSON(path).then(record => record.state))) });
const ready = async () => {
  for (let i = 0; i < 240 && !document.getElementById("lima-assistant-toggle"); i++) await wait(250);
  await gZenWorkspaces.promiseInitialized;
  for (let i = 0; i < 80 && !LimaSpaces.aiSpace(window); i++) await wait(250);
  await wait(6000);
};
const run = body => ready().then(body).then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

BUILD = COMMON + r"""
run(async () => {
  for (const name of NAMES) await LimaBridge.request("workspace.create", { name, provider: "claude" });
  for (let i = 0; i < 60 && !NAMES.every(name => folders(name).length); i++) await wait(250);
  await wait(1500);
  // As it was before Workspaces existed.
  const top = { parent: null, space: home(), pinned: true, before: [], after: [] };
  const page = gBrowser.addTab("https://example.com/mine", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true, createLazyBrowser: true });
  await gZenWorkspaces.changeWorkspaceWithID(home());
  const group = gZenFolders.createFolder([], { label: "All workspaces", workspaceId: home() });
  const personal = gZenFolders.createFolder([page], { label: "Personal", workspaceId: home() });
  gZenFolders.createFolder([], { label: "Empty", workspaceId: home() });
  for (const [name, parent] of [["Alone", null], ["First", group], ["Second", group], ["Mixed in", personal]]) putAt(window, folders(name)[0], { ...top, parent: parent?.id ?? null });
  for (const pref of ["lima.spaces.movedWorkspaces", "lima.spaces.review"]) Services.prefs.clearUserPref(pref);
  await wait(2500);
  return state();
});
"""

STATE = COMMON + "run(state);"

# Never gets as far as saving the new places, so stopping Lima now is a crash part-way.
INTERRUPT = COMMON + r"""
run(async () => {
  const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
  SessionSaver.run = () => new Promise(() => {});
  LimaSpaces.move(window, ["Alone", "All workspaces"].map(name => folders(name)[0].id)).catch(() => {});
  for (let i = 0; i < 100 && !/^Workspaces/.test(where()["All workspaces"]); i++) await wait(20);
  return { ...(await state()), pid: Services.appinfo.processID };
});
"""

SECOND_WINDOW = COMMON + r"""
run(async () => {
  const other = OpenBrowserWindow();
  for (let i = 0; i < 80 && !folders("All workspaces", other).length; i++) await wait(250);
  await wait(3000);
  const before = [where(), where(other)];
  const ids = [folders("All workspaces")[0].id];
  const restored = await LimaSpaces.restore(window, ids);
  for (let i = 0; i < 40 && !/^Browse/.test(where(other)["All workspaces"]); i++) await wait(250);
  const after = [where(), where(other)];
  const moved = await LimaSpaces.move(window, [folders("Mixed in")[0].id]);
  for (let i = 0; i < 40 && !/^Workspaces/.test(where(other)["Mixed in"]); i++) await wait(250);
  const later = [where(), where(other)];
  // Zen shows each tab in both windows. One you're on in either is in use, and
  // closing one is recorded once and undone in both.
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { tabId } = ChromeUtils.importESModule("resource://lima/LimaSidebarPlaces.sys.mjs");
  await gZenWorkspaces.changeWorkspaceWithID(home());
  const principal = Services.scriptSecurityManager.getSystemPrincipal();
  const spareURL = "https://example.com/spare";
  const lazyTab = gBrowser.addTab(spareURL, { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true });
  lazyTab.setAttribute("zen-workspace-id", home());
  const web = gBrowser.addTab("https://example.com/used", { triggeringPrincipal: principal, inBackground: true, createLazyBrowser: true });
  web.setAttribute("zen-workspace-id", home());
  await wait(2500);
  const twin = other.document.getElementById(web.id);
  other.gBrowser.selectedTab = twin;
  await wait(1500);
  const clear = await LimaTabCleanup.clearable(window, null);
  const includes = tab => clear.changes.some(change => change.tabId === tabId(tab));
  const inUse = clear.protected.find(item => item.id === tabId(web))?.reason;
  const copy = other.document.getElementById(lazyTab.id);
  const run = await LimaTabCleanup.clearFolder(window, null, { only: [tabId(lazyTab), tabId(web)] });
  await wait(3000);
  const closed = { run: run.closed, here: !lazyTab.isConnected, there: !copy.isConnected, kept: web.isConnected && twin.isConnected,
    records: (await LimaBridge.request("browsing.list", { limit: 500 })).filter(entry => entry.url === spareURL).length };
  await LimaTabCleanup.undo(window, run.id);
  await wait(3000);
  const back = [...gBrowser.tabs].filter(tab => !tab.closing && tabURL(tab) === spareURL);
  const undone = { here: back.length, there: back.length === 1 && !!other.document.getElementById(back[0].id) };
  for (const tab of [web, ...back]) if (tab.isConnected) gBrowser.removeTab(tab, { animate: false });
  other.close();
  await wait(1000);
  return { before, restored, after, moved, later, cleanup: { twin: !!twin, spare: includes(lazyTab), used: includes(web), inUse, closed, undone } };
});
"""


class Lima:
    def __init__(self, app, root):
        self.app, self.root = app, root
        self.profile = root / "profile"
        self.profile.mkdir()
        key = root / "key"
        key.write_bytes(os.urandom(32))
        key.chmod(0o600)
        self.environment = dict(os.environ, MOZ_HEADLESS="1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", LIMA_DATA_DIR=str(root / "runtime"),
                                LIMA_KEY_FILE=str(key), LIMA_WORKSPACES_ROOT=str(root / "workspaces"))

    def start(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        (self.profile / "user.js").write_text(f'user_pref("marionette.port", {port});\n')
        self.log = (self.root / "browser.log").open("ab")
        self.process = subprocess.Popen([self.app / "Contents/MacOS/lima", "-profile", self.profile, "-no-remote", "-headless", "--marionette"],
                                        env=self.environment, stdout=self.log, stderr=self.log)
        for _ in range(160):
            try:
                self.connection = socket.create_connection(("127.0.0.1", port), timeout=1)
                break
            except OSError:
                time.sleep(.25)
        else:
            raise RuntimeError("Marionette did not start")
        self.connection.settimeout(150)
        self.send = marionette(self.connection)
        self.send("WebDriver:SetTimeouts", {"script": 120000})

    def run(self, script):
        return run_script(self.send, "chrome", script)

    def quit(self):
        self.run("const done = arguments[arguments.length - 1]; window.setTimeout(() => Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit), 300); done(true);")
        self.process.wait(timeout=60)
        self.connection.close()

    def crash(self, pid):
        # Only the process this script started.
        if pid != self.process.pid:
            raise RuntimeError(f"{pid} isn't the Lima this test started ({self.process.pid})")
        os.kill(pid, signal.SIGKILL)
        self.process.wait(timeout=30)
        self.connection.close()

    def shut_down(self):
        if self.process.poll() is None:
            try:
                self.run('const done = arguments[arguments.length - 1]; ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs")'
                         '.LimaBridge.request("host.shutdown").then(() => done(true), () => done(false));')
            finally:
                self.process.terminate()
                self.process.wait(timeout=30)


OLD = {"Alone": "Browse/", "First": "Browse/All workspaces", "Second": "Browse/All workspaces", "Mixed in": "Browse/Personal",
       "All workspaces": "Browse/", "Personal": "Browse/", "Empty": "Browse/"}
MOVED = {**OLD, "Alone": "Workspaces/", "First": "Workspaces/All workspaces", "Second": "Workspaces/All workspaces", "All workspaces": "Workspaces/"}


def main(app):
    checks, seen = {}, {}
    with tempfile.TemporaryDirectory(prefix="lima-layout-qa-", dir="/tmp") as temp:
        lima = Lima(app, Path(temp))
        lima.start()
        try:
            seen["built"] = lima.run(BUILD)
            checks["built"] = seen["built"].get("where") == OLD
            lima.quit()
            lima.start()
            seen["offered"] = first = lima.run(STATE)
            checks["reviewOpensAndNothingMoves"] = first.get("where") == OLD and first["pages"] == 1 and first["review"] == "shown" and not first["records"]
            lima.quit()
            lima.start()
            seen["reopened"] = again = lima.run(STATE)
            checks["quittingDuringReview"] = again.get("where") == OLD and again["pages"] <= 1 and again["spaces"] == first["spaces"] and again["planned"] == first["planned"]
            seen["interrupted"] = stopped = lima.run(INTERRUPT)
            checks["interruptedBeforeSaving"] = stopped.get("records") == ["moving"] and stopped["where"] == MOVED
            lima.crash(stopped["pid"])
            lima.start()
            seen["recovered"] = back = lima.run(STATE)
            checks["finishedAfterCrash"] = back.get("where") == MOVED and back["records"] == ["done"] and back["spaces"] == first["spaces"] and back["planned"] == ["Mixed in"]
            lima.quit()
            lima.start()
            seen["kept"] = kept = lima.run(STATE)
            checks["keptAfterRestart"] = kept.get("where") == MOVED and kept["records"] == ["done"] and kept["pages"] <= 1 and kept["spaces"] == first["spaces"]
            seen["twoWindows"] = two = lima.run(SECOND_WINDOW)
            restored = {**MOVED, "First": OLD["First"], "Second": OLD["Second"], "All workspaces": "Browse/"}
            checks["secondWindowFollows"] = two.get("before") == [MOVED, MOVED] and two["after"] == [restored, restored] and \
                two["later"] == [{**restored, "Mixed in": "Workspaces/"}] * 2 and two["moved"] == two["restored"] == 1
            checks["cleanupInTwoWindows"] = two.get("cleanup") == {"twin": True, "spare": True, "used": False, "inUse": "You're on this tab",
                "closed": {"run": 1, "here": True, "there": True, "kept": True, "records": 1}, "undone": {"here": 1, "there": True}}
        finally:
            lima.shut_down()
    print(json.dumps(checks, indent=2))
    if not all(checks.values()) or len(checks) < 8:
        print(json.dumps(seen, indent=1))
        sys.exit(1)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
