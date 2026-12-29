#!/usr/bin/env python3
"""Containers in packaged Lima: folders whose tabs keep their own cookies.

A loopback site signs you in with a cookie, keeps local storage and
IndexedDB, serves a cacheable file and asks for an HTTP sign-in. Two
containers, Alice and Bob, made the way New Container makes them, are each
signed in to it as a different person, side by side, and the check proves:

- each container sees only its own cookie, storage, database, cache entry
  and HTTP sign-in, and an ordinary tab sees none of them;
- a sign-in popup and a redirect from a container tab stay in its container;
- every way a page opens a tab from a tab in a container's folder (⌘-click,
  middle-click, window.open, Open Link in New Tab, an expanded Glance; a
  target=_blank link opens in Glance) keeps it in the container, among its
  temporary tabs at the end of the folder under one "Temporary" label: Keep
  and a drag above the kept tabs keep one, ⌘W and middle-click close one,
  the container's own Clear All closes them and its Undo brings them back
  (the window's leaves them alone), a closed folder stays
  closed, a site rule for another container wins, a split view keeps
  working, Sync's tree leaves them out, and they're still temporary after a
  restart;
- a tab moved into a container's folder reopens there at the same address,
  with a toast whose Undo puts the original back; a tab in a call isn't
  reopened (call protection);
- Cleanup doesn't count the same page in two containers as a duplicate,
  and Forget on Close clears only the container whose last tab closed;
- Clear Container Data clears one container; Delete Container's Undo brings
  it back signed in while its toast is up, and once the toast closes (or at
  the next launch, if Lima quit first) its identity and cookies are gone;
- after a restart the folders are still containers and their tabs still run
  in them, signed in.

    python3 browser/tests/containers.py build/Lima.app [screenshot-folder]
"""
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import base64
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlparse

from lima_fixture import Lima, run_script
from site_media import PROMPT, SETUP

HITS = {"cached": 0}
PROBE = """<!doctype html><meta charset="utf-8"><title>probing</title><script>
(async () => {
  const out = { cookie: document.cookie, local: localStorage.getItem("account") };
  out.idb = await new Promise(resolve => {
    const open = indexedDB.open("lima-containers", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => resolve("error");
    open.onsuccess = () => {
      const get = open.result.transaction("kv").objectStore("kv").get("account");
      get.onsuccess = () => resolve(get.result ?? null);
      get.onerror = () => resolve("error");
    };
  });
  out.cached = await (await fetch("/cached")).text();
  out.auth = (await fetch("/auth")).status;
  document.title = "probe:" + JSON.stringify(out);
})();
</script>"""
SEED = """<!doctype html><meta charset="utf-8"><title>seeding</title><script>
(async () => {
  const value = new URLSearchParams(location.search).get("as");
  localStorage.setItem("account", value);
  await new Promise(resolve => {
    const open = indexedDB.open("lima-containers", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      tx.objectStore("kv").put(value, "account");
      tx.oncomplete = resolve;
    };
  });
  // An HTTP sign-in, remembered for this container only.
  await new Promise(resolve => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", "/auth?challenge=1", true, value, "secret");
    xhr.onloadend = resolve;
    xhr.send();
  });
  document.title = "seeded:" + value;
})();
</script>"""
POPUP = """<!doctype html><meta charset="utf-8"><title>opener</title><script>
window.limaOpen = () => window.open("/redirect", "signin", "width=480,height=600");
</script><p>Sign in</p>"""
LINKS = """<!doctype html><meta charset="utf-8"><title>links</title>
<style>a, button { display: block; margin: 12px; font: 16px sans-serif; }</style>
<a id="blank" href="/whoami?blank" target="_blank">target=_blank</a>
<a id="meta" href="/whoami?meta">command-click</a>
<a id="middle" href="/whoami?middle">middle-click</a>
<a id="menu" href="/whoami?menu">Open Link in New Tab</a>
<button id="open" onclick="window.open('/whoami?open')">window.open</button>"""
MEDIA = """<!doctype html><meta charset="utf-8"><title>call</title><script>
navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(stream => { window.stream = stream; document.title = "in call"; },
  error => { document.title = "no call: " + error.name; });
</script>"""


class Site(BaseHTTPRequestHandler):
    def page(self, body, status=200, headers=()):
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode() if isinstance(body, str) else body)

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        who = cookie["who"].value if "who" in cookie else "nobody"
        if url.path == "/login":
            user = query.get("as", ["someone"])[0]
            self.page(f"<!doctype html><title>Signed in as {user}</title>", headers=[("Set-Cookie", f"who={user}; Max-Age=86400; Path=/")])
        elif url.path == "/whoami":
            self.page(f"<!doctype html><title>who:{who}</title>")
        elif url.path == "/redirect":
            self.page("", status=302, headers=[("Location", "/whoami")])
        elif url.path == "/probe":
            self.page(PROBE)
        elif url.path == "/seed":
            self.page(SEED)
        elif url.path == "/popup":
            self.page(POPUP)
        elif url.path == "/page":
            title = query.get("t", ["Page"])[0].replace("<", "")
            self.page(f"<!doctype html><title>{title}</title><h1 style='font: 28px sans-serif; margin: 40px'>{title}</h1>")
        elif url.path == "/links":
            self.page(LINKS)
        elif url.path == "/media":
            self.page(MEDIA)
        elif url.path == "/cached":
            HITS["cached"] += 1
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Cache-Control", "max-age=3600")
            self.end_headers()
            self.wfile.write(f"copy {HITS['cached']}".encode())
        elif url.path == "/auth":
            authorization = self.headers.get("Authorization", "")
            if authorization.startswith("Basic "):
                user = base64.b64decode(authorization[6:]).decode().split(":")[0]
                self.page(f"hello {user}")
            elif "challenge" in query:
                self.page("sign in", status=401, headers=[("WWW-Authenticate", 'Basic realm="lima"')])
            else:
                # No challenge, so nothing prompts: only a remembered sign-in gets in.
                self.page("signed out", status=401)
        else:
            self.page("not found", status=404)

    def log_message(self, *_):
        pass


COMMON = r"""
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const value = await test(); if (value) return value; }
  return await test();
}
const { LimaContainers, CONTAINERS_PREF } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const system = Services.scriptSecurityManager.getSystemPrincipal();
const ctx = tab => Number(tab.getAttribute("usercontextid")) || 0;
const toasts = () => [...document.querySelectorAll("#lima-toasts .lima-toast")].map(node => node.textContent.replace(/\s+/g, " ").trim());
async function load(url, id = 0, { select = true } = {}) {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: system, userContextId: id });
  if (select) gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.webProgress && !tab.linkedBrowser.webProgress.isLoadingDocument && tab.linkedBrowser.currentURI.spec !== "about:blank");
  return tab;
}
async function titled(tab, prefix) {
  return until(() => (tab.linkedBrowser.contentTitle || tab.label || "").startsWith(prefix) && (tab.linkedBrowser.contentTitle || tab.label));
}
async function probe(origin, id) {
  const tab = await load(origin + "/probe", id);
  const title = await titled(tab, "probe:");
  gBrowser.removeTab(tab);
  return title ? JSON.parse(title.slice(6)) : null;
}
"""

SCRIPT = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenWorkspaces.promiseInitialized;
  await wait(1500);
  const out = {};
  out.enabled = Services.prefs.getBoolPref("privacy.userContext.enabled") && Services.prefs.prefIsLocked("privacy.userContext.enabled");
  // Made the way New Container makes them; the name is the folder's.
  const alice = LimaContainers.create(window, { label: "Alice", rename: false });
  const bob = LimaContainers.create(window, { label: "Bob", rename: false });
  const [a, b] = [LimaContainers.containerOfFolder(alice), LimaContainers.containerOfFolder(bob)];
  await wait(300);
  out.made = { a, b, names: [a, b].map(id => ContextualIdentityService.getPublicIdentityFromId(id)?.name),
    marked: [alice, bob].map(folder => folder.getAttribute("lima-container") && folder.getAttribute("lima-color")),
    mark: getComputedStyle(alice.querySelector(".tab-group-label-container > .tab-group-folder-icon"), "::after").maskImage,
    listed: LimaContainers.list(window).map(item => item.name) };
  // Renaming the folder (Zen's name field) renames the container; Container
  // Color recolours both.
  alice.labelElement.onRenameFinished("Alice at Work");
  await wait(200);
  out.renamed = ContextualIdentityService.getPublicIdentityFromId(a)?.name;
  alice.labelElement.onRenameFinished("Alice");
  LimaContainers.recolor(bob, "green");
  out.recolored = [ContextualIdentityService.getPublicIdentityFromId(b)?.color, bob.getAttribute("lima-color")];
  LimaContainers.recolor(bob, "purple");

  // Signed in to the same site as two people, side by side.
  for (const [id, user] of [[a, "alice"], [b, "bob"]]) {
    const login = await load(origin + "/login?as=" + user, id);
    await titled(login, "Signed in");
    gBrowser.removeTab(login);
    const seed = await load(origin + "/seed?as=" + user, id);
    out[`seed${user}`] = await titled(seed, "seeded:");
    gBrowser.removeTab(seed);
  }
  out.alice = await probe(origin, a);
  out.aliceAgain = await probe(origin, a);
  out.bob = await probe(origin, b);
  out.plain = await probe(origin, 0);
  const host = new URL(origin).hostname;
  out.cookies = [0, a, b].map(id => Services.cookies.getCookiesFromHost(host, { userContextId: id }).map(cookie => cookie.value).join(","));

  // Tabs in each container's folder, as you'd keep them.
  for (const [folder, id] of [[alice, a], [bob, b]]) {
    const tab = await load(origin + "/whoami", id);
    folder.addTabs([tab]);
    LimaContainers.keep(window, tab);
  }
  await wait(500);
  out.inFolders = [alice, bob].map(folder => [...folder.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab"))
    .map(tab => ({ ctx: ctx(tab), label: tab.label, color: tab.getAttribute("lima-container-color") })));
  // One bounded group: the open folder is a tinted panel with an edge in its
  // colour, its tabs carry no strip of their own, and a container tab
  // opened from elsewhere joins them.
  alice.collapsed = false;
  const inside = [...alice.tabs].find(tab => !tab.hasAttribute("zen-empty-tab"));
  const away = await load(origin + "/whoami?away", a, { select: false });
  await wait(300);
  const panel = getComputedStyle(alice);
  const strip = tab => getComputedStyle(tab.querySelector(".tab-background")).backgroundImage;
  out.bounded = { tinted: panel.backgroundColor !== "rgba(0, 0, 0, 0)", edge: panel.boxShadow.includes("inset"),
    insideStrip: inside ? strip(inside) : "missing", away: alice.contains(away) };
  gBrowser.removeTab(away);

  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# The popup is opened from the page itself, as a site's "Sign in" button would.
OPEN_POPUP = r"""
const done = arguments[arguments.length - 1];
(window.wrappedJSObject ?? window).limaOpen();
done(location.href);
"""

MOVE = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const out = {};
  const folders = LimaContainers.list(window);
  const alice = folders.find(item => item.name === "Alice"), bob = folders.find(item => item.name === "Bob");
  // An ordinary tab dragged into Alice: reopened there, same address.
  const plain = await load(origin + "/whoami?moved", 0);
  out.plainBefore = { ctx: ctx(plain), title: await titled(plain, "who:") };
  const plainId = plain.id;
  alice.folder.addTabs([plain]);
  const moved = await until(() => [...alice.folder.tabs].find(tab => tab.linkedBrowser.currentURI.spec.endsWith("/whoami?moved") && ctx(tab) === alice.id));
  out.moved = moved ? { ctx: ctx(moved), original: !!document.getElementById(plainId), selected: moved.selected, title: await titled(moved, "who:alice") } : null;
  out.toast = await until(() => toasts().find(text => text.startsWith("Reopened in Alice")));
  // Undo puts the original back where it was, in no container.
  const undo = [...document.querySelectorAll("#lima-toasts .lima-toast")].find(node => node.textContent.includes("Reopened in Alice"))?.querySelector(".lima-toast-undo");
  undo?.click();
  const back = await until(() => !moved?.isConnected && gBrowser.tabs.find(tab => !tab.closing && ctx(tab) === 0
    && (tab.linkedBrowser.currentURI.spec.endsWith("/whoami?moved") || tab.label?.startsWith("who:nobody"))));
  out.undone = back ? { ctx: ctx(back), inAlice: [...alice.folder.tabs].includes(back), pinned: back.pinned,
    copyLeft: [...alice.folder.tabs].some(tab => tab.linkedBrowser.currentURI.spec.endsWith("/whoami?moved")) } : null;
  if (back) gBrowser.removeTab(back);

  // Cleanup: one page open in two containers isn't a duplicate.
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const one = await load(origin + "/whoami?twice", alice.id), two = await load(origin + "/whoami?twice", bob.id);
  const three = await load(origin + "/whoami?twice", bob.id);
  const result = LimaTabCleanup.analyze(window, undefined);
  const duplicates = result.suggestions.find(item => item.id === "duplicates" || item.key === "duplicates");
  const closing = (duplicates?.changes ?? []).filter(change => change.url?.endsWith("/whoami?twice"));
  out.duplicates = { closing: closing.length, ids: closing.map(change => change.tabId), keptAlice: !closing.some(change => change.tabId === LimaTabCleanup.tabId?.(one)) };
  for (const tab of [one, two, three]) gBrowser.removeTab(tab);

  // Forget on Close clears only the container whose last tab closed.
  const host = new URL(origin).hostname;
  const { LimaForgetOnClose } = ChromeUtils.importESModule("resource://lima/LimaForgetOnClose.sys.mjs");
  LimaForgetOnClose.set(origin + "/", true);
  const throwaway = await load(origin + "/login?as=temp", 0);
  await titled(throwaway, "Signed in");
  const keep = await load(origin + "/whoami?keep", alice.id);
  gBrowser.removeTab(throwaway);
  await until(() => !Services.cookies.getCookiesFromHost(host, { userContextId: 0 }).length, 8000);
  out.forget = [0, alice.id, bob.id].map(id => Services.cookies.getCookiesFromHost(host, { userContextId: id }).length);
  out.forgetToast = toasts().find(text => text.startsWith("Forgot")) ?? null;
  LimaForgetOnClose.set(origin + "/", false);
  gBrowser.removeTab(keep);
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

CALL_OPEN = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const alice = LimaContainers.list(window).find(item => item.name === "Alice");
  window.limaCall = await load(origin + "/media", alice.id);
  return true;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# A tab in a call (Gecko's real camera and microphone, faked) is never reopened.
CALL_CHECK = COMMON + r"""
const done = arguments[arguments.length - 1];
(async () => {
  const { callProtection } = ChromeUtils.importESModule("resource://lima/LimaCallProtection.sys.mjs");
  const call = window.limaCall;
  const out = { title: await titled(call, "in call") || call.linkedBrowser.contentTitle };
  out.before = await until(() => callProtection(call), 10000);
  const bob = LimaContainers.list(window).find(item => item.name === "Bob");
  bob.folder.addTabs([call]);
  await wait(1500);
  out.after = { connected: call.isConnected && !call.closing, ctx: ctx(call), protection: callProtection(call),
    toast: toasts().find(text => text.startsWith("Kept in its own container")) ?? null };
  call.linkedBrowser.reload();
  gBrowser.removeTab(call);
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

AFTER_RESTART = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenWorkspaces.promiseInitialized;
  await until(() => LimaContainers.list(window).length >= 2, 15000);
  await wait(1500);
  const out = {};
  const folders = LimaContainers.list(window);
  out.list = folders.map(({ id, name, color, folder }) => ({ id, name, color, marked: folder.getAttribute("lima-container"),
    tabs: [...folder.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(tab => ({ ctx: ctx(tab), url: tab.linkedBrowser.currentURI.spec,
      color: tab.getAttribute("lima-container-color"), temporary: LimaContainers.isTemporary(tab) })) }));
  // Opening a restored tab: still signed in as its container's person.
  out.signedIn = [];
  for (const { folder } of folders) {
    const tab = [...folder.tabs].find(item => !item.hasAttribute("zen-empty-tab"));
    if (!tab) continue;
    gBrowser.selectedTab = tab;
    tab.linkedBrowser.reload();
    out.signedIn.push(await titled(tab, "who:") || tab.label);
  }

  // Clear Container Data: Bob's sign-in goes, Alice's stays.
  const host = new URL(origin).hostname;
  const bob = folders.find(item => item.name === "Bob"), alice = folders.find(item => item.name === "Alice");
  await LimaContainers.clearData(bob.id);
  await wait(500);
  out.cleared = [alice.id, bob.id].map(id => Services.cookies.getCookiesFromHost(host, { userContextId: id }).length);
  out.bobProbe = await probe(origin, bob.id);

  // Bob signs in again, so there's something for Delete to take.
  const relogin = await load(origin + "/login?as=bob", bob.id);
  await titled(relogin, "Signed in");
  gBrowser.removeTab(relogin);
  const toastNode = text => [...document.querySelectorAll("#lima-toasts .lima-toast")].find(node => node.textContent.includes(text));
  const cookieOf = id => Services.cookies.getCookiesFromHost(host, { userContextId: id }).length;
  const { DELETING_PREF } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const pending = () => JSON.parse(Services.prefs.getStringPref(DELETING_PREF, "[]"));
  const deleteVia = async folder => {
    LimaContainers.confirmDelete(window, folder);
    const ask = toastNode(`Delete ${folder.label}`);
    const text = ask?.textContent ?? null;
    const buttons = [...ask?.querySelectorAll(".lima-toast-actions button") ?? []].map(button => button.textContent);
    [...ask.querySelectorAll(".lima-toast-actions button")].find(button => button.textContent === "Delete Container").click();
    await until(() => !document.getElementById(folder.id) || toasts().some(item => item.startsWith("Couldn't")), 30000);
    return { text, buttons };
  };

  // Delete Container: asks once, closes its tabs; Undo while the toast is up
  // brings it back, still signed in.
  const bobFolderId = bob.folder.id;
  out.ask = await deleteVia(bob.folder);
  out.deleted = { folder: !!document.getElementById(bobFolderId), listed: LimaContainers.list(window).map(item => item.name),
    toast: await until(() => toasts().find(text => text.startsWith("Bob deleted"))), pending: pending(), identity: !!ContextualIdentityService.getPublicIdentityFromId(bob.id) };
  toastNode("Bob deleted")?.querySelector(".lima-toast-undo")?.click();
  await until(() => LimaContainers.list(window).some(item => item.name === "Bob"));
  await wait(500);
  const restored = LimaContainers.list(window).find(item => item.name === "Bob");
  out.undone = restored ? { id: restored.id, tabs: [...restored.folder.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(ctx),
    cookie: cookieOf(bob.id), pending: pending(), identity: !!ContextualIdentityService.getPublicIdentityFromId(bob.id) } : null;

  // Again, and this time the toast closes: the data and identity go.
  if (restored) {
    await deleteVia(restored.folder);
    await until(() => toastNode("Bob deleted"));
    toastNode("Bob deleted")?.querySelector(".lima-toast-close")?.click();
    await until(() => !ContextualIdentityService.getPublicIdentityFromId(bob.id) && !cookieOf(bob.id) && !pending().length, 15000);
    out.expired = { identity: !!ContextualIdentityService.getPublicIdentityFromId(bob.id), cookie: cookieOf(bob.id), pending: pending() };
  }

  // Carol is deleted and Lima quits with her toast still up.
  const carol = LimaContainers.create(window, { label: "Carol", rename: false });
  const carolId = LimaContainers.containerOfFolder(carol);
  const signin = await load(origin + "/login?as=carol", carolId);
  await titled(signin, "Signed in");
  // (A sign-in page is kept open as "signing in right now", so her tab is another page.)
  gBrowser.removeTab(signin);
  carol.addTabs([await load(origin + "/whoami", carolId)]);
  await wait(500);
  await deleteVia(carol);
  // The folder goes as its tabs close; the deletion is recorded once they have.
  await until(() => pending().includes(carolId), 10000);
  out.carol = { id: carolId, cookie: cookieOf(carolId), pending: pending(), identity: !!ContextualIdentityService.getPublicIdentityFromId(carolId) };
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

NEXT_LAUNCH = COMMON + r"""
const [origin, id, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenWorkspaces.promiseInitialized;
  const { DELETING_PREF } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const host = new URL(origin).hostname;
  const state = () => ({ identity: !!ContextualIdentityService.getPublicIdentityFromId(id),
    cookie: Services.cookies.getCookiesFromHost(host, { userContextId: id }).length,
    pending: JSON.parse(Services.prefs.getStringPref(DELETING_PREF, "[]")) });
  await until(() => { const now = state(); return !now.identity && !now.cookie && !now.pending.length; }, 20000);
  return { ...state(), listed: LimaContainers.list(window).map(item => item.name) };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

SHOW = r"""
const [theme, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  Services.prefs.setStringPref("lima.theme", theme);
  // Alice's page in front, with nothing over it.
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const alice = LimaContainers.list(window).find(item => item.name === "Alice");
  const page = alice && [...alice.folder.tabs].find(tab => !tab.hasAttribute("zen-empty-tab"));
  if (page) gBrowser.selectedTab = page;
  if (document.getElementById("lima-search-scrim")?.hidden === false) {
    ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs").LimaSearchPanel.toggle(window);
  }
  await new Promise(resolve => setTimeout(resolve, 800));
  return true;
})().then(done, error => done({ error: String(error) }));
"""


# Links opened from a container tab: each way a page opens a tab.
LINKS_SETUP = COMMON + r"""
const [origin, where, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenWorkspaces.promiseInitialized;
  Services.prefs.setBoolPref("dom.disable_open_during_load", false);
  let container = LimaContainers.list(window).find(item => item.name === "Alice");
  if (!container) {
    const folder = LimaContainers.create(window, { label: "Alice", rename: false });
    await wait(300);
    container = LimaContainers.list(window).find(item => item.name === "Alice");
  }
  const id = where === "container" ? container.id : 0;
  const page = await load(origin + "/links?" + where, id);
  if (where === "container") { container.folder.addTabs([page]); LimaContainers.keep(window, page); }
  await wait(400);
  gBrowser.selectedTab = page;
  window.limaLinkPage = page;
  window.limaLinksBefore = new Set(gBrowser.tabs);
  return { id, folder: container.folder.id };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""
LINKS_MENU = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const menu = document.getElementById("contentAreaContextMenu");
  for (let i = 0; i < 50 && menu.state !== "open"; i++) await wait(100);
  if (menu.state !== "open") return "no menu";
  // In a container Firefox names the item for it ("Open Link in New Alice Tab").
  const item = ["context-openlinkincontainertab", "context-openlinkintab"].map(id => document.getElementById(id)).find(node => node && !node.hidden);
  if (!item) {
    const shown = [...menu.children].filter(node => !node.hidden).map(node => node.id);
    menu.hidePopup();
    return "hidden: " + shown.join(",");
  }
  menu.activateItem(item);
  await wait(300);
  if (menu.state === "open") menu.hidePopup();
  return item.id;
})().then(done, error => done(String(error)));
"""
LINKS_READ = COMMON + r"""
const [folderId, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await wait(1500);
  const folder = document.getElementById(folderId);
  const folderOf = tab => { const group = tab.group; return group?.isZenFolder ? group : group?.parentElement?.closest?.("zen-folder") ?? null; };
  const made = gBrowser.tabs.filter(tab => !window.limaLinksBefore.has(tab) && !tab.closing);
  const page = window.limaLinkPage;
  const out = { page: { pinned: page.pinned, inFolder: folderOf(page)?.id === folderId, temporary: page.hasAttribute("lima-container-temp") } };
  for (const tab of made) {
    const url = tab.linkedBrowser.currentURI?.spec ?? "";
    const key = url.split("?")[1] || url;
    out[key] = { ctx: ctx(tab), pinned: tab.pinned, inFolder: folderOf(tab)?.id === folderId, group: tab.group?.id ?? null,
      temporary: tab.hasAttribute("lima-container-temp"), glance: tab.hasAttribute("zen-glance-tab"),
      lastInFolder: folder ? [...folder.tabs].filter(item => !item.hasAttribute("zen-empty-tab")).includes(tab) : false,
      afterPage: tab._tPos > page._tPos, title: tab.label };
  }
  out.made = made.map(tab => tab.linkedBrowser.currentURI?.spec ?? "");
  out.order = folder ? [...folder.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(tab => ((tab.linkedBrowser.currentURI?.spec ?? "").split("?")[1] ?? "") + (tab.hasAttribute("lima-container-temp") ? "*" : "")) : [];
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# Searching from a container: the page joins its temporary tabs, from a tab in
# its folder or one outside it, in front or behind; a search from an ordinary
# tab stays ordinary.
SEARCHED = COMMON + r"""
const [origin, folderId, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
(async () => {
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
  const folder = document.getElementById(folderId), id = LimaContainers.containerOfFolder(folder), out = { id };
  const inside = await load(origin + "/links?searchfrom", id);
  folder.addTabs([inside]);
  LimaContainers.keep(window, inside);
  const outside = await load(origin + "/links?outside", id);
  const plain = await load(origin + "/links?plain", 0);
  // One of Lima's own pages, kept in the container's folder.
  const own = await load("about:lima?view=today", 0);
  folder.addTabs([own]);
  for (const [name, from, mode, background, closed] of [["front", inside, "tab", false, true], ["here", inside, "here", false, false], ["behind", inside, "tab", true, false], ["outside", outside, "tab", false, false], ["own", own, "here", false, false], ["plain", plain, "tab", false, false]]) {
    gBrowser.selectedTab = from;
    if (closed) folder.collapsed = true;
    await wait(300);
    const before = new Set(gBrowser.tabs);
    LimaSearchPanel.open(window, "", { mode });
    const panel = LimaSearchPanel.panelFor(window);
    panel.background = background;
    panel.openURL(origin + "/whoami?search-" + name);
    panel.close({ restoreFocus: false });
    await wait(900);
    const made = gBrowser.tabs.filter(tab => !before.has(tab));
    out[name] = { count: made.length, ctx: ctx(made[0]), temporary: LimaContainers.isTemporary(made[0]), inFolder: folder.contains(made[0]), selected: made[0]?.selected, open: !folder.collapsed };
    for (const tab of made) gBrowser.removeTab(tab, { animate: false });
  }
  for (const tab of [inside, outside, own, plain]) gBrowser.removeTab(tab, { animate: false });
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# What a container's temporary tabs do next: Glance expanded, Keep, a drag
# above the kept tabs, ⌘W and middle-click, Clear All and its Undo, a closed
# folder, a site rule for another container, and Sync's tree.
LINKS_AFTER = COMMON + r"""
const [origin, folderId, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
(async () => {
  const out = {};
  const folder = document.getElementById(folderId);
  const a = LimaContainers.containerOfFolder(folder);
  const page = window.limaLinkPage;
  const byQuery = query => gBrowser.tabs.find(tab => !tab.closing && (tab.linkedBrowser.currentURI?.spec ?? "").endsWith("/whoami?" + query));
  const temp = tab => !!tab && LimaContainers.isTemporary(tab);
  const rows = () => [...folder.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab")).map(tab =>
    ((tab.linkedBrowser.currentURI?.spec ?? "").split("?")[1] ?? "") + (tab.hasAttribute("lima-container-temp") ? "*" : ""));
  // The Glance target=_blank opened: expanded, it joins the temporary tabs.
  const glance = gBrowser.tabs.find(tab => tab.hasAttribute("zen-glance-tab"));
  if (glance) {
    gBrowser.selectedTab = glance;
    await wait(300);
    await gZenGlanceManager.fullyOpenGlance();
    await wait(800);
  }
  const expanded = byQuery("blank");
  out.glance = { found: !!glance, temporary: temp(expanded), inFolder: !!expanded && folder.contains(expanded), glance: expanded?.hasAttribute("zen-glance-tab") ?? null };
  out.label = { first: [...folder.tabs].filter(tab => tab.hasAttribute("lima-container-temp-first")).length,
    header: (() => { const bar = folder.querySelector("[lima-container-temp-first]")?.previousElementSibling; return bar?.matches(".lima-container-tabs") ? bar.querySelector(".lima-tabs-head-title").textContent : null; })(),
    close: (() => { const tab = byQuery("meta"); const button = tab?.querySelector(".tab-close-button"); return button ? getComputedStyle(button).display : null; })() };
  gBrowser.selectedTab = page;
  await wait(200);

  // Keep: the tab stays in Alice for good, above the temporary ones.
  const meta = byQuery("meta");
  LimaContainers.keep(window, meta);
  await wait(400);
  out.keep = { temporary: temp(meta), pinned: meta.pinned, inFolder: folder.contains(meta), rows: rows() };
  // A temporary tab dragged above a kept one is kept where you put it.
  const middle = byQuery("middle");
  gBrowser.moveTabBefore(middle, page);
  await wait(400);
  out.dragged = { temporary: temp(middle), inFolder: folder.contains(middle), rows: rows() };

  // ⌘W closes a temporary tab (Zen would only unload a kept one).
  const open = byQuery("open");
  gBrowser.selectedTab = open;
  await wait(200);
  document.getElementById("cmd_close").doCommand();
  await wait(800);
  out.commandW = { closed: !open.isConnected || open.closing, pageUnloaded: false };
  // ...and middle-click.
  const menu = byQuery("menu");
  if (menu) {
    menu.dispatchEvent(new MouseEvent("click", { button: 1, bubbles: true, cancelable: true }));
    await wait(800);
  }
  out.middleClick = { closed: !menu || !menu.isConnected || menu.closing };
  // ⌘W on a kept tab is still Zen's own (it stays, unloaded).
  gBrowser.selectedTab = meta;
  await wait(200);
  document.getElementById("cmd_close").doCommand();
  await wait(800);
  out.commandWKept = { open: meta.isConnected && !meta.closing };
  gBrowser.selectedTab = page;
  await wait(200);

  // Sync's tree of a linked Alice leaves the temporary tabs out.
  const { LimaSync } = ChromeUtils.importESModule("resource://lima/LimaSync.sys.mjs");
  const SYNC = "lima.sync.containers";
  const had = Services.prefs.getStringPref(SYNC, "");
  Services.prefs.setStringPref(SYNC, JSON.stringify({ [a]: { mode: "map", channel: "c:alice", cookies: false } }));
  try {
    const records = await LimaSync.collect.containerTabs(window);
    const text = JSON.stringify(records);
    out.sync = { kept: text.includes("/links?container"), temporary: text.includes("/whoami?blank"), records: records.length };
  } catch (error) { out.sync = { error: String(error) }; }
  if (had) Services.prefs.setStringPref(SYNC, had); else Services.prefs.clearUserPref(SYNC);

  // A split view of a kept tab and a temporary one: a link from it still joins, and the split stays.
  const fromPage = query => gBrowser.addTab(origin + "/whoami?" + query, { triggeringPrincipal: system, userContextId: a, relatedToCurrent: true, inBackground: true });
  const side = fromPage("side");
  await wait(400);
  try {
    gZenViewSplitter.splitTabs([page, side], "vsep");
    await wait(800);
    gBrowser.selectedTab = page;
    const fromSplit = fromPage("from-split");
    await wait(400);
    out.split = { split: !!page.group?.hasAttribute("split-view-group") && page.group === side.group, inFolder: folder.contains(page.group),
      fromSplit: temp(fromSplit), sideTemp: side.hasAttribute("lima-container-temp") };
    gZenViewSplitter.unsplitCurrentView();
    await wait(800);
  } catch (error) { out.split = { error: String(error) }; }
  gBrowser.selectedTab = page;
  await wait(300);
  fromPage("clear-1"); fromPage("clear-2");
  await wait(500);

  // The window's Clear All leaves them alone. Alice's own closes them; her kept tabs stay; Undo brings them back, still temporary.
  const { LimaTabCleanup } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const before = rows();
  const { temporaryCount } = ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs");
  const spared = rows();
  const wide = await LimaTabCleanup.clear(window);
  await wait(600);
  out.windowClear = { before: spared, rows: rows() };
  if (wide.id) await LimaTabCleanup.undo(window, wide.id);
  await wait(600);
  out.count = temporaryCount(gZenWorkspaces.activeWorkspaceElement);
  const cleared = await LimaTabCleanup.clear(window, { within: folder });
  await wait(600);
  out.countAfter = temporaryCount(gZenWorkspaces.activeWorkspaceElement);
  out.clear = { closed: cleared.closed, rows: rows(), before };
  if (cleared.id) await LimaTabCleanup.undo(window, cleared.id);
  await wait(1200);
  out.undo = { rows: rows(), blank: temp(byQuery("blank")), clear: temp(byQuery("clear-1")) };

  // A closed folder stays closed for a tab opened behind the page, and its row lights.
  folder.collapsed = true;
  await wait(400);
  const behind = gBrowser.addTab(origin + "/whoami?behind", { triggeringPrincipal: system, userContextId: a, relatedToCurrent: true, inBackground: true });
  await wait(30);
  const { LimaSignal } = ChromeUtils.importESModule("resource://lima/LimaSignal.sys.mjs");
  out.collapsed = { temporary: temp(behind), collapsed: folder.collapsed, signal: LimaSignal.of(folder) };
  await wait(400);
  folder.collapsed = false;

  // A site rule for Bob wins over Alice's temporary tabs.
  const { LimaContainerRules } = ChromeUtils.importESModule("resource://lima/LimaContainerRules.sys.mjs");
  let bob = LimaContainers.list(window).find(item => item.name === "Bob");
  if (!bob) { LimaContainers.create(window, { label: "Bob", rename: false }); await wait(300); bob = LimaContainers.list(window).find(item => item.name === "Bob"); }
  const routed = origin.replace("127.0.0.1", "localhost") + "/whoami?routed";
  LimaContainerRules.addRule("localhost", bob.id, "site");
  gBrowser.addTab(routed, { triggeringPrincipal: system, userContextId: a, relatedToCurrent: true, inBackground: true });
  const landed = await until(() => gBrowser.tabs.find(tab => !tab.closing && (tab.linkedBrowser.currentURI?.spec ?? "") === routed && ctx(tab) === bob.id), 8000);
  await wait(500);
  out.routed = { ctx: landed ? ctx(landed) : null, inBob: !!landed && bob.folder.contains(landed), temporary: temp(landed),
    leftInAlice: gBrowser.tabs.filter(tab => !tab.closing && folder.contains(tab) && (tab.linkedBrowser.currentURI?.spec ?? "") === routed).length };
  LimaContainerRules.setRules(LimaContainerRules.rules().filter(rule => rule.host !== "localhost"));
  out.rows = rows();
  return out;
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

# For the screenshots: Alice with two tabs she keeps and three pages opened from them.
SHOTS_SETUP = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenWorkspaces.promiseInitialized;
  await wait(1500);
  let alice = LimaContainers.list(window).find(item => item.name === "Alice");
  if (!alice) { LimaContainers.create(window, { label: "Alice", rename: false }); await wait(300); alice = LimaContainers.list(window).find(item => item.name === "Alice"); }
  const kept = [];
  for (const path of ["/page?t=Inbox", "/page?t=Team%20calendar"]) {
    const tab = await load(origin + path, alice.id);
    alice.folder.addTabs([tab]);
    LimaContainers.keep(window, tab);
    kept.push(tab);
  }
  await wait(1200);
  gBrowser.selectedTab = kept[1];
  for (const title of ["Q4 report", "Invoice 1042", "Account settings"]) {
    gBrowser.addTab(origin + "/page?t=" + encodeURIComponent(title), { triggeringPrincipal: system, userContextId: alice.id, relatedToCurrent: true, inBackground: true });
    await wait(300);
  }
  await wait(1500);
  const first = alice.folder.querySelector("[lima-container-temp-first]");
  const bar = first?.previousElementSibling, style = bar && getComputedStyle(bar);
  return { rows: [...alice.folder.tabs].map(tab => tab.label + (tab.hasAttribute("lima-container-temp") ? " (temporary)" : "")),
    header: style ? [bar.textContent, style.width, style.display] : null };
})().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""


def switch_to_page(send, suffix):
    send("Marionette:SetContext", {"value": "content"})
    handles = send("WebDriver:GetWindowHandles", {})
    for handle in (handles if isinstance(handles, list) else handles.get("value", [])):
        send("WebDriver:SwitchToWindow", {"handle": handle})
        if send("WebDriver:GetCurrentURL", {})["value"].endswith(suffix):
            return True
    return False


def link_click(send, selector, button=0, meta=False):
    send("Marionette:SetContext", {"value": "content"})
    element = send("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
    reference = {"element-6066-11e4-a52e-4f735466cecf": next(iter(element.values()))}
    keys = [{"type": "keyDown", "value": ""}] if meta else [{"type": "pause", "duration": 0}]
    send("WebDriver:PerformActions", {"actions": [
        {"type": "key", "id": "keys", "actions": keys + [{"type": "pause", "duration": 0}, {"type": "pause", "duration": 0}]},
        {"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "origin": reference, "x": 0, "y": 0},
            {"type": "pointerDown", "button": button}, {"type": "pointerUp", "button": button}]}]})
    send("WebDriver:ReleaseActions", {})
    time.sleep(.6)


def run_links(lima, origin, where="container"):
    """Opens a tab every way a page can from a tab in Alice's folder (or a
    plain tab), and reads where each landed."""
    send = lima.send
    made = run_script(send, "chrome", LINKS_SETUP, [origin, where])
    if "error" in made:
        raise RuntimeError(made["error"])
    if not switch_to_page(send, "/links?" + where):
        raise RuntimeError("the links page never appeared")
    link_click(send, "#blank")
    switch_to_page(send, "/links?" + where)
    link_click(send, "#meta", meta=True)
    link_click(send, "#middle", button=1)
    link_click(send, "#open")
    switch_to_page(send, "/links?" + where)
    link_click(send, "#menu", button=2)
    menu = run_script(send, "chrome", LINKS_MENU)
    read = run_script(send, "chrome", LINKS_READ, [made["folder"]])
    read["menuItem"] = menu
    read["folder"] = made["folder"]
    return read


def run_links_after(lima, origin, folder):
    return run_script(lima.send, "chrome", LINKS_AFTER, [origin, folder])


def searched_problems(got):
    if "error" in got:
        return [f"searching from a container: {got['error']}"]
    problems = []
    for name in ("front", "here", "behind", "outside", "own"):
        tab = got[name]
        if tab["count"] != 1 or tab["ctx"] != got["id"] or not tab["temporary"] or not tab["inFolder"] or tab["selected"] != (name != "behind"):
            problems.append(f"a search from a container ({name}) opens in its temporary tabs: {tab}")
    if not got["front"]["open"]:
        problems.append(f"the container opens to show the page you searched for: {got['front']}")
    if got["plain"]["count"] != 1 or got["plain"]["ctx"] or got["plain"]["inFolder"]:
        problems.append(f"a search from an ordinary tab stays out of containers: {got['plain']}")
    return problems


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:900]}")


def main(app, shots=None):
    with tempfile.TemporaryDirectory(prefix="lima-containers-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1100, "height": 760})
            first = run_script(lima.send, "chrome", SCRIPT, [origin])
            print(json.dumps(first, indent=1))
            if "error" in first:
                raise RuntimeError(first["error"])
            check(first, problems, first["enabled"], "containers should be on and locked on")
            made = first["made"]
            check(made, problems, made["a"] and made["b"] and made["a"] != made["b"] and made["names"] == ["Alice", "Bob"],
                  "New Container should make two separate named identities")
            check(made, problems, all(made["marked"]) and "container" in (made["mark"] or ""), "container folders should carry a colour and the mark")
            check(made, problems, sorted(made["listed"]) == ["Alice", "Bob"], "both containers should be listed")
            bounded = first.get("bounded") or {}
            check(bounded, problems, bounded.get("tinted") and bounded.get("edge") and (bounded.get("insideStrip") == "none" or bounded.get("insideStrip", "").count("/ 0)") == 2)
                  and bounded.get("away"), "a container folder and its tabs should read as one bounded group")
            check(first, problems, first["renamed"] == "Alice at Work", "renaming the folder should rename its container")
            check(first, problems, first["recolored"] == ["green", "green"], "Container Color should recolour the folder and the container")
            alice, again, bob, plain = first["alice"], first["aliceAgain"], first["bob"], first["plain"]
            check(first, problems, alice and "who=alice" in alice["cookie"] and alice["local"] == "alice" and alice["idb"] == "alice",
                  "Alice's container should hold Alice's cookie, storage and database")
            check(first, problems, bob and "who=bob" in bob["cookie"] and bob["local"] == "bob" and bob["idb"] == "bob",
                  "Bob's container should hold Bob's cookie, storage and database")
            check(first, problems, plain and not plain["cookie"] and plain["local"] is None and plain["idb"] is None,
                  "an ordinary tab should see neither container's data")
            check(first, problems, alice and again and alice["cached"] == again["cached"] and bob["cached"] != alice["cached"] and plain["cached"] not in (alice["cached"], bob["cached"]),
                  "each container should have its own HTTP cache (one copy per container, reused within it)")
            check(first, problems, alice and alice["auth"] == 200 and bob["auth"] == 200 and plain["auth"] == 401,
                  "an HTTP sign-in should be remembered per container only")
            check(first, problems, first["cookies"][0] == "" and first["cookies"][1] == "alice" and first["cookies"][2] == "bob",
                  "Gecko's cookie store should key the cookies by container")
            check(first, problems, all(tabs and all(tab["ctx"] == made[key] and tab["color"] for tab in tabs) for tabs, key in zip(first["inFolders"], "ab")),
                  "tabs kept in a container's folder should run in it and carry its colour")

            # The popup, opened from the page as a site's Sign In button does.
            popup = run_popup(lima, origin)
            print(json.dumps(popup, indent=1))
            check(popup, problems, popup and popup.get("userContextId") == made["a"] and popup.get("title") == "who:alice",
                  "a sign-in popup and its redirect should stay in the opener's container, signed in")

            moves = run_script(lima.send, "chrome", MOVE, [origin])
            print(json.dumps(moves, indent=1))
            if "error" in moves:
                raise RuntimeError(moves["error"])
            check(moves, problems, moves["plainBefore"]["ctx"] == 0 and moves["plainBefore"]["title"] == "who:nobody", "the ordinary tab should start signed out")
            check(moves, problems, moves["moved"] and moves["moved"]["ctx"] == made["a"] and not moves["moved"]["original"] and moves["moved"]["title"] == "who:alice",
                  "a tab moved into Alice should reopen there, at the same address, signed in as Alice")
            check(moves, problems, moves["toast"] and "Undo" in moves["toast"], "the move should say so in a toast with Undo")
            check(moves, problems, moves["undone"] and moves["undone"]["ctx"] == 0 and not moves["undone"]["inAlice"] and not moves["undone"]["copyLeft"],
                  "Undo should bring the original back, in no container, and close the copy")
            check(moves, problems, moves["duplicates"]["closing"] == 1, "Cleanup should close the copy within one container, not the same page in another container")
            check(moves, problems, moves["forget"][0] == 0 and moves["forget"][1] >= 1 and moves["forget"][2] >= 1,
                  "Forget on Close should clear only the container whose last tab closed")

            # Links from a tab in Alice's folder stay with Alice, as her temporary tabs.
            links = run_links(lima, origin, "container")
            print(json.dumps(links, indent=1))
            if "error" in links:
                raise RuntimeError(links["error"])
            for kind in ("meta", "middle", "open", "menu"):
                item = links.get(kind) or {}
                check(links, problems, item.get("ctx") == made["a"] and item.get("pinned") and item.get("inFolder") and item.get("temporary"),
                      f"a tab opened from Alice's folder ({kind}) should stay in Alice, among her temporary tabs")
            check(links, problems, links.get("menuItem") == "context-openlinkincontainertab", "Open Link in New Tab should be on a container page's menu")
            check(links, problems, (links.get("blank") or {}).get("glance"), "a target=_blank link should still open in Glance")
            def section(rows):
                """Kept rows first, then the temporary ones (marked *), never mixed."""
                marks = [row.endswith("*") for row in rows]
                return marks == sorted(marks)
            check(links, problems, section(links["order"]) and "container" in links["order"] and links["order"][-1].endswith("*"),
                  "the temporary tabs should follow the tabs Alice keeps")
            searched = run_script(lima.send, "chrome", SEARCHED, [origin, links["folder"]])
            print(json.dumps(searched, indent=1))
            problems += searched_problems(searched)
            after_links = run_links_after(lima, origin, links["folder"])
            print(json.dumps(after_links, indent=1))
            if "error" in after_links:
                raise RuntimeError(after_links["error"])
            check(after_links, problems, after_links["glance"] == {"found": True, "temporary": True, "inFolder": True, "glance": False},
                  "a Glance from Alice's tab, expanded, should join her temporary tabs")
            check(after_links, problems, after_links["label"]["first"] == 1 and (after_links["label"]["header"] or "").startswith("Tabs")
                  and after_links["label"]["close"] == "block", "the temporary tabs should sit under one Tabs header, each with a close button")
            check(after_links, problems, not after_links["keep"]["temporary"] and after_links["keep"]["pinned"] and after_links["keep"]["inFolder"]
                  and section(after_links["keep"]["rows"]) and after_links["keep"]["rows"].index("meta") == after_links["keep"]["rows"].index("container") + 1, "Keep should make a temporary tab one Alice keeps, above the temporary ones")
            check(after_links, problems, not after_links["dragged"]["temporary"] and section(after_links["dragged"]["rows"])
                  and after_links["dragged"]["rows"].index("middle") + 1 == after_links["dragged"]["rows"].index("container"),
                  "a temporary tab dragged above a kept one should be kept where it was put")
            check(after_links, problems, after_links["commandW"]["closed"] and after_links["middleClick"]["closed"] and after_links["commandWKept"]["open"],
                  "⌘W and middle-click should close a temporary tab, and leave a kept one to Zen")
            check(after_links, problems, after_links["sync"].get("kept") and after_links["sync"].get("temporary") is False,
                  "a linked container's synced tree should leave its temporary tabs out")
            split = after_links["split"]
            check(after_links, problems, split.get("split") and split.get("inFolder") and split.get("fromSplit"),
                  "a split view in Alice should keep working, and a link from it should join her temporary tabs")
            clear = after_links["clear"]
            check(after_links, problems, after_links["windowClear"]["rows"] == after_links["windowClear"]["before"],
                  "The window's Clear All should leave a container's temporary tabs alone")
            check(after_links, problems, after_links["count"] == after_links["countAfter"], "The window's count should leave out a container's temporary tabs")
            check(after_links, problems, clear["closed"] >= 4 and not any(row.endswith("*") for row in clear["rows"]) and "container" in clear["rows"],
                  "Alice's own Clear All should close her temporary tabs and keep the tabs she keeps")
            check(after_links, problems, after_links["undo"]["rows"] == clear["before"] and after_links["undo"]["blank"] and after_links["undo"]["clear"],
                  "Clear All's Undo should bring Alice's temporary tabs back, still temporary, where they were")
            check(after_links, problems, after_links["collapsed"] == {"temporary": True, "collapsed": True, "signal": "flash"},
                  "a tab opened behind the page in a closed container should join it, leave it closed and light its row")
            check(after_links, problems, after_links["routed"].get("inBob") and after_links["routed"].get("temporary") and after_links["routed"].get("leftInAlice") == 0,
                  "a site rule for Bob should win over Alice's temporary tabs")
            temporary_before_restart = [row[:-1] for row in after_links["rows"] if row.endswith("*")]

            run_script(lima.send, "chrome", SETUP)
            run_script(lima.send, "chrome", CALL_OPEN, [origin])
            allowed = run_script(lima.send, "chrome", PROMPT, [True])
            call = run_script(lima.send, "chrome", CALL_CHECK)
            print(json.dumps({"prompt": allowed, "call": call}, indent=1))
            if "error" in call:
                raise RuntimeError(call["error"])
            check(call, problems, call["before"] == "active" and call["after"]["connected"] and call["after"]["ctx"] == made["a"]
                  and call["after"]["protection"] == "active" and call["after"]["toast"],
                  "a tab in a call should never be reopened, and say why")

            if shots:
                for theme in ("light", "dark"):
                    run_script(lima.send, "chrome", SHOW, [theme])
                    lima.send("Marionette:SetContext", {"value": "chrome"})
                    path = Path(shots) / f"containers-{theme}.png"
                    path.write_bytes(base64.b64decode(lima.send("WebDriver:TakeScreenshot", {"full": False})["value"]))
                run_script(lima.send, "chrome", SHOW, ["system"])

            # Restart: the folders are still containers, their tabs still in them.
            lima.quit()
            lima.start()
            after = run_script(lima.send, "chrome", AFTER_RESTART, [origin])
            print(json.dumps(after, indent=1))
            if "error" in after:
                raise RuntimeError(after["error"])
            names = {item["name"]: item for item in after["list"]}
            check(after, problems, set(names) >= {"Alice", "Bob"}, "both containers should come back after a restart")
            for name, key in (("Alice", "a"), ("Bob", "b")):
                item = names.get(name)
                check(after, problems, item and item["id"] == made[key] and item["marked"] and item["tabs"]
                      and all(tab["ctx"] == made[key] and tab["color"] for tab in item["tabs"]),
                      f"{name}'s tabs should be restored in {name}'s container")
            check(after, problems, sorted(after["signedIn"]) == ["who:alice", "who:bob"], "restored container tabs should still be signed in")
            restored = [urlparse(tab["url"]).query for tab in names.get("Alice", {}).get("tabs", []) if tab.get("temporary")]
            check(after, problems, temporary_before_restart and all(query in restored for query in temporary_before_restart),
                  f"Alice's temporary tabs should still be temporary after a restart ({temporary_before_restart})")
            check(after, problems, after["cleared"][0] >= 1 and after["cleared"][1] == 0 and after["bobProbe"] and not after["bobProbe"]["cookie"]
                  and after["bobProbe"]["local"] is None and after["bobProbe"]["auth"] == 401,
                  "Clear Container Data should clear Bob's cookies, storage and sign-in, and keep Alice's")
            ask, deleted = after["ask"], after["deleted"]
            check(after, problems, ask["buttons"] == ["Delete Container", "Cancel"] and "sign-ins" in (ask["text"] or ""),
                  "Delete Container should ask once, saying its sign-ins and data go too")
            check(after, problems, not deleted["folder"] and "Bob" not in deleted["listed"] and deleted["toast"]
                  and deleted["pending"] == [made["b"]] and deleted["identity"],
                  "Delete should close the container's tabs at once and keep its identity, pending, while Undo is offered")
            undone = after["undone"]
            check(after, problems, undone and undone["id"] == made["b"] and undone["tabs"] and all(id == made["b"] for id in undone["tabs"])
                  and undone["cookie"] >= 1 and undone["identity"] and not undone["pending"],
                  "Undo should bring the container back with its tabs, still signed in")
            check(after, problems, after.get("expired") == {"identity": False, "cookie": 0, "pending": []},
                  "once the Undo toast closes, the container's identity and cookies should be gone")
            carol = after["carol"]
            check(after, problems, carol["pending"] == [carol["id"]] and carol["identity"] and carol["cookie"] >= 1,
                  "a container deleted just before quitting should wait, pending, with its data")

            # Quit inside Carol's Undo window: the next launch clears her.
            lima.quit()
            lima.start()
            last = run_script(lima.send, "chrome", NEXT_LAUNCH, [origin, carol["id"]])
            print(json.dumps(last, indent=1))
            check(last, problems, last == {"identity": False, "cookie": 0, "pending": [], "listed": ["Alice"]},
                  "after a quit inside the Undo window, the next launch should remove the container and its data")
            if problems:
                raise RuntimeError("\n".join(problems))
            print("Containers kept cookies, storage, cache and sign-ins apart, kept popups and restored tabs in their container, and respected calls, Cleanup and Forget on Close.")
        finally:
            server.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


def run_popup(lima, origin):
    """Opens the sign-in popup from Alice's page (content), then reads where it landed (chrome)."""
    setup = COMMON + r"""
const [origin, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  Services.prefs.setBoolPref("dom.disable_open_during_load", false);
  const a = LimaContainers.list(window).find(item => item.name === "Alice").id;
  window.limaPopupBefore = new Set([...Services.wm.getEnumerator(null)]);
  window.limaTabsBefore = new Set(gBrowser.tabs);
  window.limaOpener = await load(origin + "/popup", a);
  return true;
})().then(done, error => done({ error: String(error) }));
"""
    run_script(lima.send, "chrome", setup, [origin])
    # Marionette's content context follows the selected tab.
    handles = lima.send("WebDriver:GetWindowHandles", {})
    lima.send("Marionette:SetContext", {"value": "content"})
    current = lima.send("WebDriver:GetWindowHandle", {})["value"]
    for handle in (handles if isinstance(handles, list) else handles.get("value", [])):
        lima.send("WebDriver:SwitchToWindow", {"handle": handle})
        url = lima.send("WebDriver:GetCurrentURL", {})["value"]
        if url.endswith("/popup"):
            break
    run_script(lima.send, "content", OPEN_POPUP)
    read = COMMON + r"""
const done = arguments[arguments.length - 1];
(async () => {
  const found = await until(() => {
    for (const other of Services.wm.getEnumerator("navigator:browser")) {
      const browsers = other === window ? gBrowser.tabs.filter(tab => !window.limaTabsBefore.has(tab)).map(tab => tab.linkedBrowser)
        : [other.gBrowser?.selectedBrowser].filter(Boolean);
      for (const browser of browsers) {
        if (browser.currentURI?.spec?.endsWith("/whoami") && browser.contentTitle?.startsWith("who:")) {
          return { kind: other === window ? "tab" : "window", url: browser.currentURI.spec, title: browser.contentTitle,
            userContextId: browser.browsingContext?.originAttributes?.userContextId ?? null, win: other };
        }
      }
    }
    return null;
  }, 15000);
  if (found?.win && found.win !== window) found.win.close();
  else if (found) for (const tab of gBrowser.tabs) if (!window.limaTabsBefore.has(tab) && tab.linkedBrowser.currentURI.spec.endsWith("/whoami")) gBrowser.removeTab(tab);
  gBrowser.removeTab(window.limaOpener);
  if (found) delete found.win;
  return found;
})().then(done, error => done({ error: String(error) }));
"""
    return run_script(lima.send, "chrome", read)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2] if len(sys.argv) > 2 else None)
