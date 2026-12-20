#!/usr/bin/env python3
"""Containers in packaged Lima: folders whose tabs keep their own cookies.

A loopback site signs you in with a cookie, keeps local storage and
IndexedDB, serves a cacheable file and asks for an HTTP sign-in. Two
containers, Alice and Bob, made the way New Container makes them, are each
signed in to it as a different person, side by side, and the check proves:

- each container sees only its own cookie, storage, database, cache entry
  and HTTP sign-in, and an ordinary tab sees none of them;
- a sign-in popup and a redirect from a container tab stay in its container;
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
    mark: getComputedStyle(alice.querySelector(".tab-group-label-container"), "::after").maskImage,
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
  }
  await wait(500);
  out.inFolders = [alice, bob].map(folder => [...folder.tabs].filter(tab => !tab.hasAttribute("zen-empty-tab"))
    .map(tab => ({ ctx: ctx(tab), label: tab.label, color: tab.getAttribute("lima-container-color") })));
  // One bounded group: the open folder is a tinted panel with an edge in its
  // colour, its tabs carry no strip of their own, and a container tab
  // outside the folder keeps the strip.
  alice.collapsed = false;
  const inside = [...alice.tabs].find(tab => !tab.hasAttribute("zen-empty-tab"));
  const away = await load(origin + "/whoami?away", a, { select: false });
  await wait(300);
  const panel = getComputedStyle(alice);
  const strip = tab => getComputedStyle(tab.querySelector(".tab-background")).backgroundImage;
  out.bounded = { tinted: panel.backgroundColor !== "rgba(0, 0, 0, 0)", edge: panel.boxShadow.includes("inset"),
    insideStrip: inside ? strip(inside) : "missing", awayStrip: away.group ? "grouped" : strip(away) };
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
      color: tab.getAttribute("lima-container-color") })) }));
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
            check(bounded, problems, bounded.get("tinted") and bounded.get("edge") and bounded.get("insideStrip") == "none"
                  and "gradient" in (bounded.get("awayStrip") or ""), "a container folder and its tabs should read as one bounded group")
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
