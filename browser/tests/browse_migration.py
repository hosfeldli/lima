#!/usr/bin/env python3
"""Verify that merged browser rows and workspace resource bookmarks survive restart."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from lima_fixture import Lima


COMMON = r"""
const done = arguments[arguments.length - 1];
const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
const { tabURL } = ChromeUtils.importESModule("resource://lima/LimaTabs.sys.mjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const principal = Services.scriptSecurityManager.getSystemPrincipal();
const sourceURL = "https://example.com/legacy-resource";
const groupLabel = "Migrated temporary group";
const testHost = "migration.example.test";
const credentialOrigin = "https://" + testHost;
const profileData = async () => {
  const passwords = await Services.logins.searchLoginsAsync({ origin: credentialOrigin });
  const cookie = attrs => Services.cookies.getCookiesFromHost(testHost, attrs).find(cookie => cookie.name === "fixture")?.value;
  return {
    savedLogin: passwords.some(login => login.username === "fixture" && login.password === "synthetic-test-password"),
    defaultCookie: cookie({}) === "default",
    containerCookie: cookie({ userContextId: 2 }) === "container",
    privateCookieAbsent: !cookie({ privateBrowsingId: 1 }),
  };
};
const bookmarkCount = async () => {
  const matching = [];
  await PlacesUtils.bookmarks.fetch({ url: sourceURL }, result => matching.push(result));
  return matching.length;
};
const inspect = async () => {
  const group = [...document.querySelectorAll("tab-group")].find(row => row.label === groupLabel);
  const folder = [...document.querySelectorAll("zen-folder")].find(row => row.label === "Legacy personal folder");
  const child = folder?.groupContainer.querySelector(":scope > zen-folder");
  const split = [...document.querySelectorAll("tab-group[split-view-group]")].find(row =>
    [...row.tabs].some(tab => tabURL(tab).endsWith("/split-left")));
  const tab = [...(child?.tabs ?? [])].find(item => tabURL(item) === "https://example.com/in-pinned-folder");
  return {
    splitVisible: split?.closest("zen-workspace")?.id === gZenWorkspaces.activeWorkspace,
    split: [...(split?.tabs ?? [])].map(tab => tabURL(tab).split("/").at(-1)),
    folderVisible: folder?.closest("zen-workspace")?.id === gZenWorkspaces.activeWorkspace,
    nested: child?.label, nestedContainer: Number(tab?.getAttribute("usercontextid")),
    visible: group?.closest("zen-workspace")?.id === gZenWorkspaces.activeWorkspace,
    label: group?.label, color: group?.color, collapsed: group?.collapsed,
    members: [...(group?.tabs ?? [])].map(tab => [tabURL(tab).split("/").at(-1), Number(tab.getAttribute("usercontextid"))]),
    resource: await bookmarkCount(),
  };
};
const workspaces = () => [...document.querySelectorAll("zen-folder")];
const workspaceState = () => {
  const live = workspaces().find(row => row.label === "Legacy resources");
  const stored = workspaces().find(row => row.label === "Stored only");
  return {
    live: live?.id, liveColor: live?.getAttribute("lima-color"),
    liveTabs: [...(live?.tabs ?? [])].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(tab => [tabURL(tab).split("/").at(-1), Number(tab.getAttribute("usercontextid"))]),
    stored: stored?.groupContainer.querySelector(":scope > zen-folder")?.label,
    storedTabs: [...(stored?.tabs ?? [])].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(tab => tabURL(tab).split("/").at(-1)),
    done: Services.prefs.getBoolPref("lima.migration.workspaceFoldersComplete", false),
    private: document.documentElement.hasAttribute("privatebrowsingmode"),
  };
};
const run = async action => {
  await gZenWorkspaces.promiseInitialized;
  for (let i = 0; i < 100 && !Services.prefs.getStringPref("lima.sidebar.container", ""); i++) await wait(100);
  await wait(500);
  return action();
};
"""

SEED = COMMON + r"""
run(async () => {
  const LoginInfo = Components.Constructor("@mozilla.org/login-manager/loginInfo;1", Ci.nsILoginInfo, "init");
  await Services.logins.addLoginAsync(new LoginInfo(credentialOrigin, credentialOrigin, null, "fixture",
    "synthetic-test-password", "username", "password"));
  for (const [value, attrs] of [["default", {}], ["container", { userContextId: 2 }], ["private", { privateBrowsingId: 1 }]]) {
    const cookie = Services.cookies.add(testHost, "/", "fixture", value, true, true, !!attrs.privateBrowsingId,
      Date.now() + 86400000, attrs, Ci.nsICookie.SAMESITE_LAX, Ci.nsICookie.SCHEME_HTTPS);
    if (cookie.result !== Ci.nsICookieValidation.eOK) throw new Error(`Unable to seed ${value} cookie (result ${cookie.errorString}).`);
  }
  const manager = gZenWorkspaces;
  const original = manager.activeWorkspaceElement;
  // A selected placeholder is omitted from the saved session. Keep a real
  // selected tab outside the test group so native restore needn't expand it.
  const selected = gBrowser.addTab("about:lima?view=notes", { triggeringPrincipal: principal, inBackground: true });
  selected.setAttribute("zen-workspace-id", original.id);
  gBrowser.selectedTab = selected;
  gBrowser.pinTab(selected);
  const source = await manager.createAndSaveWorkspace("Legacy browser space", "", true);
  for (let i = 0; i < 50 && !manager.workspaceElement(source.uuid); i++) await wait(100);
  await manager.changeWorkspaceWithID(source.uuid);
  const tabs = ["one", "two"].map((name, i) => {
    const tab = gBrowser.addTab("https://example.com/" + name, {
      triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, userContextId: i + 1,
    });
    tab.setAttribute("zen-workspace-id", source.uuid);
    return tab;
  });
  const group = gBrowser.addTabGroup(tabs, { label: groupLabel, color: "orange", insertBefore: tabs[0] });
  group.collapsed = true;
  await manager.changeWorkspaceWithID(original.id);
  gBrowser.selectedTab = selected;
  const legacy = await manager.createAndSaveWorkspace("Workspaces", "", true);
  for (let i = 0; i < 50 && !manager.workspaceElement(legacy.uuid); i++) await wait(100);
  Services.prefs.setStringPref("lima.spaces.ai", legacy.uuid);
  Services.prefs.setBoolPref("lima.sidebar.spaces", true);
  Services.prefs.setBoolPref("lima.sidebar.hasUsedSpaces", true);

  // A Lima 5 AI workspace, seeded into the runtime store before the restart.
  const workspace = { id: "11111111-1111-4111-8111-111111111111" };
  await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.menuGuid,
    type: PlacesUtils.bookmarks.TYPE_FOLDER, title: "Fixture existing bookmarks", guid: "limaTestBkms" });
  await PlacesUtils.bookmarks.insert({ parentGuid: "limaTestBkms", url: sourceURL, title: "Saved resource" });
  await manager.changeWorkspaceWithID(legacy.uuid);
  const kept = gBrowser.addTab("https://example.com/in-pinned-folder", {
    triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, userContextId: 2,
  });
  kept.setAttribute("zen-workspace-id", legacy.uuid);
  const liveTab = gBrowser.addTab("https://example.com/workspace-live", {
    triggeringPrincipal: principal, createLazyBrowser: true, inBackground: true, userContextId: 2,
  });
  const live = gZenFolders.createFolder([liveTab], { label: "Legacy resources", workspaceId: legacy.uuid });
  live.setAttribute("lima-workspace", workspace.id);
  Services.prefs.setStringPref(`lima.sidebar.workspace.${encodeURIComponent(workspace.id)}.color`, "green");
  Services.prefs.setStringPref("lima.workspaces.sidebar", JSON.stringify({
    [workspace.id]: { folder: live.id, bookmarks: "limaTestBkms" }
  }));
  Services.prefs.clearUserPref("lima.migration.workspaceFoldersComplete");
  Services.prefs.clearUserPref("lima.migration.workspaceFolderMap");
  const parent = gZenFolders.createFolder([], { label: "Legacy personal folder", workspaceId: legacy.uuid });
  const child = gZenFolders.createFolder([kept], { label: "Nested folder", workspaceId: legacy.uuid });
  parent.groupContainer.append(child);
  const splitMembers = ["split-left", "split-right"].map(name => {
    const tab = gBrowser.addTab("https://example.com/" + name, { triggeringPrincipal: principal, inBackground: true });
    tab.setAttribute("zen-workspace-id", legacy.uuid);
    return tab;
  });
  gZenViewSplitter.splitTabs(splitMembers, "vsep", -1);
  await manager.changeWorkspaceWithID(original.id);
  gBrowser.selectedTab = selected;
  await SessionSaver.run();
  await wait(1500);
  return { layout: await inspect(), workspace: workspaceState() };
}).then(done, error => done({ error: String(error), stack: error.stack }));
"""

CHECK = COMMON + r"""
run(async () => {
  for (let i = 0; i < 120 && !workspaceState().done; i++) await wait(100);
  return { layout: await inspect(), workspace: workspaceState(), profile: await profileData(),
    legacyMenu: !!document.getElementById("lima-folder-chat"),
    legacyFolder: !!document.querySelector("zen-folder[lima-workspace]") };
}).then(done, error => done({ error: String(error), stack: error.stack }));
"""


# The runtime hands workspaces to the migration newest first, and Lima 5
# profiles can hold them in any order, so the test seeds both. With "Stored
# only" newer, its saved tab is added before the other workspace's bookmarks are
# imported; with it older, that tab is the last row added before the session save.
LEGACY_WORKSPACES = {
    "workspaces": [
        {"id": "11111111-1111-4111-8111-111111111111", "value": {
            "id": "11111111-1111-4111-8111-111111111111", "name": "Legacy resources", "directory": "/tmp/legacy-resources",
            "hue": 0, "provider": "claude", "tabs": [], "bookmarks": [], "createdAt": 1, "token": "fixture-token"}},
        {"id": "22222222-2222-4222-8222-222222222222", "value": {
            "id": "22222222-2222-4222-8222-222222222222", "name": "Stored only", "directory": "/tmp/stored-only",
            "hue": 0, "provider": "claude", "bookmarks": [], "createdAt": 2, "token": "fixture-token",
            "tabs": [{"url": "https://example.com/stored-entry", "title": "Stored entry", "folder": "Research"}]}},
    ],
    "resource-associations": [
        {"id": "fixture-link", "value": {
            "id": "fixture-link", "workspaceID": "11111111-1111-4111-8111-111111111111", "kind": "page",
            "reference": "https://example.com/legacy-resource", "title": "Saved resource", "pinned": False,
            "source": "user", "createdAt": 1}},
    ],
}


ORDERS = {
    # Creation times of ("Legacy resources", "Stored only").
    "stored-first": (1, 2),
    "stored-last": (2, 1),
}


def legacy_workspaces(order):
    records = json.loads(json.dumps(LEGACY_WORKSPACES))
    for record, created in zip(records["workspaces"], ORDERS[order]):
        record["value"]["createdAt"] = created
    return records


def seed_legacy_workspaces(app, lima, root, order):
    """Writes Lima 5 workspace records the way that version saved them."""
    records = root / "legacy.json"
    records.write_text(json.dumps(legacy_workspaces(order)))
    subprocess.run([app / "Contents/MacOS/lima-host", "seed-legacy-fixture", records], env=lima.environment, check=True)


def check(app, order):
    expected = {"visible": True, "splitVisible": True, "split": ["split-left", "split-right"], "folderVisible": True, "nested": "Nested folder", "nestedContainer": 2, "label": "Migrated temporary group", "collapsed": True,
                "color": "orange", "members": [["one", 1], ["two", 2]], "resource": 1}
    with tempfile.TemporaryDirectory(prefix="lima-browse-qa-", dir="/tmp") as folder:
        root = Path(folder)
        lima = Lima(app, root)
        try:
            lima.start()
            first = lima.run(SEED)
            if first.get("layout") != {**expected, "visible": False, "folderVisible": False, "splitVisible": False}:
                raise RuntimeError(f"Could not create the legacy layout: {first}")
            # Seeded while Lima runs, so the migration first sees them at the restart.
            seed_legacy_workspaces(app, lima, root, order)
            lima.quit()
            lima.start()
            expected_restart = {"layout": expected, "legacyMenu": False, "legacyFolder": False, "workspace": {
                "done": True, "private": False, "live": first["workspace"]["live"],
                "liveColor": "green", "liveTabs": [["workspace-live", 2]], "stored": "Research", "storedTabs": ["stored-entry"],
            }, "profile": {"savedLogin": True, "defaultCookie": True, "containerCookie": True, "privateCookieAbsent": True}}
            restarted = lima.run(CHECK)
            if restarted != expected_restart:
                raise RuntimeError(f"Merge after restart: {restarted}")
            # Emulate shutdown after the imported rows and bookmark GUIDs were saved,
            # before the completion marker. The next start must reuse that state.
            assert lima.run("""const done = arguments[arguments.length - 1];
              Services.prefs.clearUserPref("lima.migration.workspaceFoldersComplete");
              Services.prefs.savePrefFile(null);
              done(true);""")
            lima.quit()
            lima.start()
            repeated = lima.run(CHECK)
            if repeated != expected_restart:
                raise RuntimeError(f"Merge repeated or changed the layout: {repeated}")
            print(f"{order}: passed")
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-5000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


def main(app, orders):
    for order in orders:
        check(app, order)


if __name__ == "__main__":
    # browse_migration.py <Lima.app> [stored-first|stored-last ...]; both by default.
    main(Path(sys.argv[1]).resolve(), sys.argv[2:] or list(ORDERS))
