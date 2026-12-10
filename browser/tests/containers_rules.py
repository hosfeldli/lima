#!/usr/bin/env python3
"""Container rules and settings in packaged Lima (round 8, I1–I14).

A loopback site answers on 127.0.0.1 and on localhost (two sites), and a
loopback HTTP proxy records what reaches it. The check proves, in a real
profile:

- I1 site rules: "Always open 127.0.0.1 in Work" and a path rule for
  localhost/work send typed addresses, page navigations, Lima Search and
  links from other apps to the rule's container, closing the tab that only
  existed for the load; a redirect bouncing between two ruled sites stops;
  the rules are in Settings → Browsing;
- I2 links from an app with a container rule open in it, others don't;
- I3 a learned "Work?" chip appears, changes nothing, and a click reopens;
- I4 Lima Search, split, Mini Lima and Glance from a Work tab stay in Work,
  and Work's tabs rank first;
- I5 the account chip (with its label) in Lima Search and the site panel;
- I6 the toolbar tint;
- I7 storage per container and clearing one site in one container;
- I8 a throwaway container goes, with its cookies, with its last tab;
- I9 per-container proxy, DNS mode, strict tracking (no cross-site cookies),
  strict blocking (nothing from other sites) and Forget on Close;
- I10 saved logins tagged per container fill only there;
- I11 moving a page with typed text into a container asks, and Open a Copy
  keeps the original;
- I12 ⌃1 and "New Tab in Work";
- I13 the setup exports without cookies and imports on another profile;
- I14 Browsing Rewind and Read Later bring a page back in its container;
- the vault counts as a container throughout.

    python3 browser/tests/containers_rules.py build/Lima.app
"""
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlparse

from lima_fixture import Lima, run_script

SEEN = []          # (host, path, cookie header) of every request the site got
PROXIED = []       # absolute URLs the proxy got


class Site(BaseHTTPRequestHandler):
    def page(self, body, status=200, headers=()):
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        host = (self.headers.get("Host") or "").split(":")[0]
        SEEN.append((host, url.path, self.headers.get("Cookie", ""), url.query))
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        who = cookie["who"].value if "who" in cookie else "nobody"
        port = self.server.server_port
        if url.path == "/login":
            user = query.get("as", ["someone"])[0]
            self.page(f"<!doctype html><title>Signed in as {user}</title>", headers=[("Set-Cookie", f"who={user}; Max-Age=86400; Path=/")])
        elif url.path == "/bounce":
            # A sign-in hop between two sites whose rules name different containers.
            target = f"http://localhost:{port}/work/bounce" if host == "127.0.0.1" else f"http://127.0.0.1:{port}/bounce"
            self.page("", status=302, headers=[("Location", target)])
        elif url.path == "/third":
            # A page that pulls a resource from the other site, which tries to set a cookie.
            other = "localhost" if host == "127.0.0.1" else "127.0.0.1"
            tag = query.get("c", ["x"])[0]
            self.page(f'<!doctype html><title>third</title><img src="http://{other}:{port}/pixel?c={tag}">')
        elif url.path == "/pixel":
            self.send_response(200)
            self.send_header("Content-Type", "image/gif")
            self.send_header("Set-Cookie", "tracker=1; Max-Age=86400; Path=/")
            self.end_headers()
            self.wfile.write(b"GIF89a\x01\x00\x01\x00\x00\x00\x00;")
        elif url.path == "/form":
            self.page('<!doctype html><title>form</title><input id="note" type="text">')
        elif url.path == "/signin":
            self.page('<!doctype html><title>signin</title><form action="/login"><input name="u" id="u" autocomplete="username">'
                      '<input name="p" id="p" type="password" autocomplete="current-password"><button>Go</button></form>')
        else:
            self.page(f"<!doctype html><title>who:{who}:{url.path}</title><a id=go href='http://127.0.0.1:{port}/linked'>go</a>")

    def log_message(self, *_):
        pass


class Proxy(BaseHTTPRequestHandler):
    def do_GET(self):
        PROXIED.append(self.path)
        body = b"<!doctype html><title>proxied</title>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


COMMON = r"""
const done = arguments[arguments.length - 1];
const port = arguments[0];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(test, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const value = await test(); if (value) return value; }
  return await test();
}
const A = `http://127.0.0.1:${port}`, B = `http://localhost:${port}`;
const system = Services.scriptSecurityManager.getSystemPrincipal();
const { LimaContainers } = ChromeUtils.importESModule("resource://lima/LimaContainers.sys.mjs");
const { LimaContainerRules } = ChromeUtils.importESModule("resource://lima/LimaContainerRules.sys.mjs");
const { LimaContainerPolicy } = ChromeUtils.importESModule("resource://lima/LimaContainerPolicy.sys.mjs");
const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const ctx = tab => Number(tab?.getAttribute?.("usercontextid")) || 0;
const spec = tab => tab?.linkedBrowser?.currentURI?.spec ?? "";
const live = () => gBrowser.tabs.filter(tab => !tab.closing);
const withURL = url => live().filter(tab => spec(tab) === url);
const toasts = () => [...document.querySelectorAll("#lima-toasts .lima-toast")].map(node => node.textContent.replace(/\s+/g, " ").trim());
const ids = () => window.limaIds;
async function load(url, id = 0, select = true) {
  const tab = gBrowser.addTab(url, { triggeringPrincipal: system, userContextId: id });
  if (select) gBrowser.selectedTab = tab;
  await until(() => tab.linkedBrowser.webProgress && !tab.linkedBrowser.webProgress.isLoadingDocument && spec(tab) !== "about:blank");
  return tab;
}
const cookieNames = (host, id) => Services.cookies.getCookiesFromHost(host, { userContextId: id }).map(cookie => cookie.name).sort();
const run = fn => fn().then(done, error => done({ error: `${error}\n${error.stack}` }));
"""

SETUP = COMMON + r"""
run(async () => {
  await until(() => window.limaAttached, 30000);
  await gZenWorkspaces.promiseInitialized;
  await wait(1500);
  const work = LimaContainers.create(window, { label: "Work", rename: false });
  const home = LimaContainers.create(window, { label: "Home", rename: false });
  window.limaIds = { work: LimaContainers.containerOfFolder(work), home: LimaContainers.containerOfFolder(home) };
  const { LimaVault } = ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs");
  await LimaVault.create(window);
  window.limaIds.vault = LimaVault.id;
  await wait(500);
  return { ...window.limaIds, rulesModule: !!window.limaContainerRules, chip: !!document.getElementById("lima-container-suggest") };
});
"""

RULES = COMMON + r"""
run(async () => {
  const { work, home } = ids();
  const out = {};
  LimaContainerRules.addRule("127.0.0.1", work);
  LimaContainerRules.addRule(`localhost/work`, home);
  out.rules = LimaContainerRules.rules().map(rule => `${rule.kind}:${rule.host}${rule.path}→${rule.container}`);
  // Typed into a new tab: the load reopens in Work and the blank tab closes.
  const before = live().length;
  openTrustedLinkIn(`${A}/typed`, "tab");
  const typed = await until(() => withURL(`${A}/typed`).find(tab => ctx(tab) === work));
  await wait(800);
  out.typed = { ctx: ctx(typed), copies: withURL(`${A}/typed`).length, extra: live().length - before, folder: typed?.group?.id === LimaContainers.folderFor(window, work)?.id,
    toast: toasts().find(text => text.startsWith("Opened in Work")) ?? null };
  // A page you were on navigates to a ruled site: it stays, Work opens beside it.
  const page = await load(`${B}/start`);
  const pageId = page.id;
  page.linkedBrowser.fixupAndLoadURIString(`${A}/nav`, { triggeringPrincipal: system });
  const nav = await until(() => withURL(`${A}/nav`).find(tab => ctx(tab) === work));
  await wait(500);
  out.navigated = { ctx: ctx(nav), originalKept: !!document.getElementById(pageId) && spec(page).endsWith("/start"), copies: withURL(`${A}/nav`).length };
  gBrowser.removeTab(page);
  // A path rule: localhost/work/… goes to Home, the rest of localhost doesn't.
  openTrustedLinkIn(`${B}/work/inbox`, "tab");
  const pathed = await until(() => withURL(`${B}/work/inbox`)[0]);
  await wait(800);
  openTrustedLinkIn(`${B}/elsewhere`, "tab");
  const other = await until(() => withURL(`${B}/elsewhere`)[0]);
  await wait(800);
  out.path = { inbox: ctx(pathed), elsewhere: ctx(other) };
  // Lima Search, from an ordinary tab.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  gBrowser.selectedTab = other;
  LimaSearchPanel.open(window, "");
  const panel = LimaSearchPanel.panelFor(window);
  panel.openURL(`${A}/searched`);
  panel.close();
  const searched = await until(() => withURL(`${A}/searched`).find(tab => ctx(tab) === work), 8000);
  out.search = { found: !!searched, ctx: ctx(searched), panel: !!panel };
  // A link from another app.
  const uri = Services.io.newURI(`${A}/external`);
  browserDOMWindow.openURI(uri, null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, system, null);
  const external = await until(() => withURL(`${A}/external`).find(tab => ctx(tab) === work));
  await wait(800);
  out.external = { ctx: ctx(external), copies: withURL(`${A}/external`).length };
  // A redirect bouncing between two ruled sites ends instead of looping.
  const start = live().length;
  openTrustedLinkIn(`${A}/bounce`, "tab");
  await wait(6000);
  const settled = live().length;
  await wait(2000);
  out.bounce = { opened: settled - start, stable: live().length === settled };
  for (const tab of live()) if (/\/(typed|nav|work\/inbox|elsewhere|searched|external|bounce|work\/bounce)$/.test(spec(tab)) && !tab.selected) gBrowser.removeTab(tab);
  return out;
});
"""

APPS = COMMON + r"""
run(async () => {
  const { work, home } = ids();
  const out = {};
  LimaContainerRules.setAppRule("com.example.chat", "Example Chat", home);
  const original = LimaContainerRules.sourceApp;
  let app = { bundleId: "com.example.chat", name: "Example Chat" };
  LimaContainerRules.sourceApp = async () => app;
  try {
    browserDOMWindow.openURI(Services.io.newURI(`${B}/from-chat`), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, system, null);
    const chat = await until(() => withURL(`${B}/from-chat`)[0]);
    await wait(1000);
    out.chat = { ctx: ctx(chat), copies: withURL(`${B}/from-chat`).length };
    app = { bundleId: "com.example.mail", name: "Mail" };
    browserDOMWindow.openURI(Services.io.newURI(`${B}/from-mail`), null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB, Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, system, null);
    const mail = await until(() => withURL(`${B}/from-mail`).find(tab => tab.linkedBrowser.contentTitle?.startsWith("who:")));
    await wait(500);
    out.mail = { ctx: ctx(mail), copies: withURL(`${B}/from-mail`).length, title: mail?.linkedBrowser.contentTitle ?? null };
    out.hook = LimaContainerRules.containerForApp("com.example.chat") === home && LimaContainerRules.containerForApp("com.example.mail") === 0;
    for (const tab of [...withURL(`${B}/from-chat`), ...withURL(`${B}/from-mail`)]) gBrowser.removeTab(tab);
  } finally {
    LimaContainerRules.sourceApp = original;
  }
  return out;
});
"""

LEARNED = COMMON + r"""
run(async () => {
  const { work } = ids();
  const out = {};
  const { LimaLearning } = ChromeUtils.importESModule("resource://lima/LimaLearning.sys.mjs");
  Services.prefs.setBoolPref("lima.learning.enabled", true);
  await wait(800);
  // You filed pages from localhost/notes/… into Work by hand, several times.
  const folder = LimaContainers.folderFor(window, work);
  for (let i = 0; i < 6; i++) {
    const tab = await load(`${B}/notes/${i}`, work, false);
    LimaLearning.filed(window, [tab], folder);
    await wait(150);
    gBrowser.removeTab(tab);
  }
  await wait(800);
  const page = await load(`${B}/notes/new`, 0);
  const chip = document.getElementById("lima-container-suggest");
  out.shown = !!(await until(() => !chip.hidden && chip.limaSuggestion, 10000));
  out.label = chip.querySelector("label")?.getAttribute("value") ?? null;
  // Nothing moved by itself.
  await wait(1000);
  out.untouched = { ctx: ctx(page), connected: page.isConnected };
  LimaContainerRules.acceptSuggestion(window, chip.limaSuggestion);
  const moved = await until(() => withURL(`${B}/notes/new`).find(tab => ctx(tab) === work));
  out.accepted = { ctx: ctx(moved), originalGone: !page.isConnected || page.closing };
  for (const tab of withURL(`${B}/notes/new`)) gBrowser.removeTab(tab);
  Services.prefs.setBoolPref("lima.learning.enabled", false);
  return out;
});
"""

STAY = COMMON + r"""
run(async () => {
  const { work } = ids();
  const out = {};
  LimaContainerRules.updateSettings(work, { label: "alice@corp", tint: true });
  const page = await load(`${B}/in-work`, work);
  await wait(300);
  out.tint = { attr: document.documentElement.getAttribute("lima-container-tint"),
    shadow: getComputedStyle(document.getElementById("zen-appcontent-navbar-wrapper") ?? document.documentElement).boxShadow };
  // Lima Search from a Work tab: its chip, and pages open in Work.
  const { LimaSearchPanel } = ChromeUtils.importESModule("resource://lima/LimaSearchPanel.sys.mjs");
  LimaSearchPanel.open(window, "");
  await wait(300);
  const account = document.getElementById("lima-search-account");
  out.searchChip = { hidden: account?.hidden ?? null, text: account?.textContent ?? null, color: account?.getAttribute("lima-container-color") ?? null };
  const panel = LimaSearchPanel.panelFor(window);
  out.panel = !!panel;
  panel?.openURL(`${B}/from-search`);
  const fromSearch = await until(() => withURL(`${B}/from-search`)[0]);
  out.fromSearch = ctx(fromSearch);
  // Its tabs come first among open tabs.
  const plain = await load(`${B}/plain-tab`, 0, false);
  gBrowser.selectedTab = page;
  out.tabOrder = panel ? panel.tabRows("").slice(0, 2).map(row => row.inCurrentContainer) : null;
  // Split view.
  if (panel) { panel.overrideWhere = "split"; panel.openURL(`${B}/split`); }
  const split = await until(() => withURL(`${B}/split`)[0], 8000);
  out.split = ctx(split);
  // Mini Lima.
  gBrowser.selectedTab = page;
  if (panel) { panel.overrideWhere = "mini"; await panel.openURL(`${B}/mini`); }
  const mini = await until(() => {
    for (const other of Services.wm.getEnumerator("navigator:browser")) {
      if (!other.limaMini || !other.gBrowser) continue;
      const tab = [...other.gBrowser.tabs].find(item => spec(item) === `${B}/mini`);
      if (tab) return { tab, win: other };
    }
    return null;
  }, 15000);
  out.mini = mini ? ctx(mini.tab) : null;
  mini?.win.close();
  // Glance from a Work tab.
  gBrowser.selectedTab = page;
  const rect = gBrowser.selectedBrowser.getBoundingClientRect();
  try {
    gZenGlanceManager.openGlance({ url: `${B}/glance`, triggeringPrincipal: system, clientX: rect.left + 50, clientY: rect.top + 50, width: 0, height: 0 });
    const glance = await until(() => withURL(`${B}/glance`)[0], 8000);
    out.glance = ctx(glance);
    gZenGlanceManager.closeGlance?.({ onTabClose: true });
  } catch (error) { out.glance = `error: ${error}`; }
  await wait(800);
  // The site panel's container line, for a Work page.
  gBrowser.selectedTab = page;
  const { LimaSitePanel } = ChromeUtils.importESModule("resource://lima/LimaSitePanel.sys.mjs");
  const sitePanel = await LimaSitePanel.open(window);
  const section = document.getElementById("lima-site-container");
  const chip = document.getElementById("lima-site-chip");
  out.sitePanel = { found: !!sitePanel, chip: chip?.textContent?.replace(/\s+/g, " ").trim() ?? null,
    text: section && !section.hidden ? section.textContent.replace(/\s+/g, " ").trim() : null,
    options: [...section?.querySelectorAll("select.lima-container-rule option") ?? []].map(option => option.textContent) };
  await LimaSitePanel.close(window);
  // ⌃1: a new tab in the sidebar's first container (Work).
  const count = live().length;
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true, bubbles: true }));
  await wait(500);
  out.ctrl1 = { opened: live().length - count, ctx: ctx(gBrowser.selectedTab) };
  if (panel?.isOpen) panel.close();
  const { getCommand } = ChromeUtils.importESModule("resource://lima/ui/commands.sys.mjs");
  const command = getCommand(`container-tab:${work}`);
  out.command = command ? { title: command.title, shortcut: command.shortcut ?? null } : null;
  out.fresh = !!getCommand("container-tab:fresh");
  out.vaultCommand = getCommand(`container-tab:${ids().vault}`)?.title ?? null;
  LimaContainerRules.updateSettings(work, { tint: false });
  for (const tab of live()) if (!tab.selected && /\/(in-work|from-search|plain-tab|split)$/.test(spec(tab))) gBrowser.removeTab(tab);
  return out;
});
"""

STORAGE = COMMON + r"""
run(async () => {
  const { work, home } = ids();
  const out = {};
  for (const [id, who] of [[work, "w"], [home, "h"]]) {
    const tab = await load(`${A}/login?as=${who}`, id, false);
    await until(() => tab.linkedBrowser.contentTitle?.startsWith("Signed in"));
    gBrowser.removeTab(tab);
  }
  const state = await LimaContainerRules.storage();
  const site = list => (list ?? []).find(item => item.site === "127.0.0.1");
  out.listed = Object.fromEntries(state.containers.map(item => [item.name, site(item.sites)?.cookies ?? 0]));
  out.vaultListed = state.containers.some(item => item.vault);
  await LimaContainerRules.clearSite(work, "127.0.0.1");
  await wait(300);
  out.after = { work: cookieNames("127.0.0.1", work), home: cookieNames("127.0.0.1", home) };
  return out;
});
"""

FRESH = COMMON + r"""
run(async () => {
  const out = {};
  const tab = LimaContainerRules.newThrowaway(window);
  const id = ctx(tab);
  out.made = { id, throwaway: LimaContainerRules.settings(id).throwaway, name: ContextualIdentityService.getPublicIdentityFromId(id)?.name };
  tab.linkedBrowser.fixupAndLoadURIString(`${A}/login?as=fresh`, { triggeringPrincipal: system });
  await until(() => tab.linkedBrowser.contentTitle?.startsWith("Signed in"));
  out.cookie = cookieNames("127.0.0.1", id);
  const folderId = LimaContainers.folderFor(window, id)?.id;
  gBrowser.removeTab(tab);
  await until(() => !ContextualIdentityService.getPublicIdentityFromId(id), 10000);
  await wait(300);
  out.gone = { identity: !!ContextualIdentityService.getPublicIdentityFromId(id), cookie: cookieNames("127.0.0.1", id),
    folder: !!(folderId && document.getElementById(folderId)), settings: Object.hasOwn(LimaContainerRules.allSettings(), id),
    toast: toasts().find(text => text.startsWith("Fresh Container cleared")) ?? null };
  return out;
});
"""

POLICY = COMMON + r"""
run(async () => {
  const { work, home } = ids();
  const proxyPort = arguments[1];
  const out = {};
  // A proxy for Work only.
  LimaContainerRules.updateSettings(work, { proxy: `http://127.0.0.1:${proxyPort}` });
  await wait(200);
  const proxied = await load("http://lima-proxy-check.invalid/", work);
  out.proxy = await until(() => proxied.linkedBrowser.contentTitle === "proxied" && "proxied", 8000) || proxied.linkedBrowser.contentTitle;
  gBrowser.removeTab(proxied);
  LimaContainerRules.updateSettings(work, { proxy: null });
  // Secure DNS off for Home: its requests carry TRR mode 1 (disabled).
  LimaContainerRules.updateSettings(home, { dns: "off" });
  await wait(200);
  const modes = [];
  const watch = { observe(subject) {
    try {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      if (channel.URI.spec.includes("/dns-check")) modes.push([channel.loadInfo.originAttributes.userContextId, channel.getTRRMode()]);
    } catch (error) { modes.push(String(error)); }
  } };
  Services.obs.addObserver(watch, "http-on-modify-request");
  for (const id of [home, 0]) gBrowser.removeTab(await load(`${B}/dns-check`, id, false));
  Services.obs.removeObserver(watch, "http-on-modify-request");
  out.dns = modes;
  LimaContainerRules.updateSettings(home, { dns: "default" });
  // Strict tracking in Work: a page on 127.0.0.1 loads a pixel from
  // localhost, which tries to set a cookie. Twice, so a kept cookie would
  // go back. Home, standard, keeps it (partitioned, as Firefox does).
  const anyCookies = (host, id) => Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId: id }), host).map(cookie => cookie.name);
  LimaContainerRules.updateSettings(work, { tracking: "strict" });
  await wait(200);
  for (const id of [work, home]) {
    for (let i = 0; i < 2; i++) { gBrowser.removeTab(await load(`${A}/third?c=${id === work ? "strict" : "standard"}`, id, false)); await wait(600); }
  }
  out.trackingCookies = { strict: anyCookies("localhost", work), standard: anyCookies("localhost", home) };
  LimaContainerRules.updateSettings(work, { tracking: "standard" });
  // Strict blocking in Home: the pixel from the other site never loads.
  LimaContainerRules.updateSettings(home, { adblock: "strict" });
  await wait(200);
  gBrowser.removeTab(await load(`${B}/third?c=blocked`, home, false));
  await wait(800);
  LimaContainerRules.updateSettings(home, { adblock: "standard" });
  // And with nothing strict, the same page does load it.
  gBrowser.removeTab(await load(`${B}/third?c=open`, 0, false));
  await wait(800);
  // Forget on Close for all of Work: closing its last 127.0.0.1 tab clears
  // Work's cookies there, and leaves Home's.
  LimaContainerRules.updateSettings(work, { forget: true });
  const signin = await load(`${A}/login?as=forget`, work, false);
  await until(() => signin.linkedBrowser.contentTitle?.startsWith("Signed in"));
  const homeTab = await load(`${A}/login?as=homekeeps`, home, false);
  await until(() => homeTab.linkedBrowser.contentTitle?.startsWith("Signed in"));
  gBrowser.removeTab(homeTab);
  out.forgetBefore = cookieNames("127.0.0.1", work);
  gBrowser.removeTab(signin);
  out.forgetAfter = await until(() => !cookieNames("127.0.0.1", work).length && "cleared", 6000) || cookieNames("127.0.0.1", work);
  out.forgetHome = cookieNames("127.0.0.1", home);
  LimaContainerRules.updateSettings(work, { forget: false });
  return out;
});
"""

PASSWORDS = COMMON + r"""
run(async () => {
  const { work, home } = ids();
  const out = {};
  const make = (user) => {
    const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
    login.init(A, A, null, user, "secret-" + user, "u", "p");
    return login;
  };
  const [workLogin] = await Services.logins.addLogins([make("worker")]);
  const [openLogin] = await Services.logins.addLogins([make("anyone")]);
  const guid = login => login.QueryInterface(Ci.nsILoginMetaInfo).guid;
  await LimaContainerPolicy.tagLogin(guid(workLogin), work);
  // A login saved while a Home tab on the site is in front is tagged Home.
  const homePage = await load(`${A}/signin`, home);
  const [homeLogin] = await Services.logins.addLogins([make("homebody")]);
  await until(async () => (await LimaContainerPolicy.loginTags())[guid(homeLogin)]?.includes(home), 5000);
  out.tags = Object.fromEntries(Object.entries(await LimaContainerPolicy.loginTags()).map(([key, value]) => [key === guid(workLogin) ? "worker" : key === guid(homeLogin) ? "homebody" : key, value]));
  // What each container's sign-in form is given to fill.
  const filled = async id => {
    const tab = id === home ? homePage : await load(`${A}/signin`, id);
    const actor = tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor("LoginManager");
    const data = await actor.sendLoginDataToChild(A, A, {});
    if (tab !== homePage) gBrowser.removeTab(tab);
    return data.logins.map(login => login.username).sort();
  };
  out.fill = { work: await filled(work), home: await filled(home), plain: await filled(0) };
  gBrowser.removeTab(homePage);
  for (const login of await Services.logins.getAllLogins()) { try { await (Services.logins.removeLoginAsync ?? Services.logins.removeLogin)?.call(Services.logins, login); } catch {} }
  return out;
});
"""

TYPED_OPEN = COMMON + r"""
run(async () => {
  const tab = await load(`${B}/form`, 0);
  window.limaTyped = tab;
  return true;
});
"""

TYPE = r"""
const done = arguments[arguments.length - 1];
const input = document.getElementById("note");
done(!!input);
"""

TYPED_MOVE = COMMON + r"""
run(async () => {
  const { work } = ids();
  const out = {};
  const tab = window.limaTyped;
  const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
  await TabStateFlusher.flush(tab.linkedBrowser);
  out.saved = JSON.parse(SessionStore.getTabState(tab)).formdata ?? null;
  const folder = LimaContainers.folderFor(window, work);
  folder.addTabs([tab]);
  out.toast = await until(() => toasts().find(text => text.includes("text you typed")), 8000);
  await wait(300);
  out.kept = { connected: tab.isConnected, ctx: ctx(tab), inWork: folder.contains(tab) };
  const node = [...document.querySelectorAll("#lima-toasts .lima-toast")].find(item => item.textContent.includes("text you typed"));
  [...node?.querySelectorAll(".lima-toast-actions button") ?? []].find(button => button.textContent === "Open a Copy")?.click();
  const copy = await until(() => withURL(`${B}/form`).find(item => ctx(item) === work));
  out.copy = { ctx: ctx(copy), original: tab.isConnected && ctx(tab) === 0 };
  for (const item of withURL(`${B}/form`)) gBrowser.removeTab(item);
  return out;
});
"""

SETUP_FILE = COMMON + r"""
run(async () => {
  const { work, home, vault } = ids();
  const out = {};
  LimaContainerRules.updateSettings(home, { proxy: "socks5://127.0.0.1:9", label: "me@home" });
  LimaContainerRules.addRule("github.com", work);
  LimaContainerRules.addRule("bank.example", vault);
  const setup = LimaContainerRules.exportSetup();
  const text = JSON.stringify(setup);
  out.names = setup.containers.map(item => item.name).sort();
  out.vault = setup.containers.find(item => item.vault)?.name ?? null;
  out.leaks = ["who=", "cookie", "secret-", "userContextId"].filter(word => text.toLowerCase().includes(word.toLowerCase()));
  out.rules = setup.rules.length;
  // On "another Mac": a renamed Work comes back, and a new container is made.
  const other = JSON.parse(text);
  other.containers.find(item => item.name === "Work").name = "Work 2026";
  other.containers.push({ key: "travel-key-1", name: "Travel", color: "orange", settings: { label: "trips" } });
  other.rules.push({ host: "travel.example", kind: "site", path: "", container: "travel-key-1" });
  const result = LimaContainerRules.importSetup(window, other);
  out.imported = result;
  const travel = LimaContainerRules.containers().find(item => item.name === "Travel");
  out.travel = travel ? { label: travel.settings.label, color: travel.color, rule: LimaContainerRules.ruleFor("https://travel.example/")?.container === travel.id } : null;
  out.workName = ContextualIdentityService.getPublicIdentityFromId(work)?.name;
  out.folderName = LimaContainers.folderFor(window, work)?.label ?? null;
  ContextualIdentityService.update(work, "Work", "fingerprint", "blue");
  LimaContainers.folderFor(window, work).label = "Work";
  out.vaultInList = LimaContainerRules.containers().some(item => item.id === vault && item.vault);
  return out;
});
"""

RESTORE = COMMON + r"""
run(async () => {
  const { home, work } = ids();
  const out = {};
  const { LimaBrowsingRewind } = ChromeUtils.importESModule("resource://lima/LimaBrowsingRewind.sys.mjs");
  const { LimaBridge } = ChromeUtils.importESModule("resource://lima/LimaBridge.sys.mjs");
  // A Home tab that isn't in Home's folder (opened from a Home page).
  const tab = await load(`${B}/rewind-me`, home, false);
  gBrowser.removeTab(tab);
  const entry = await until(async () => (await LimaBridge.request("browsing.list", { limit: 20 })).find(item => item.url === `${B}/rewind-me`), 10000);
  out.recorded = entry ? entry.userContextId ?? null : "missing";
  // Firefox's closed-tab list would bring it back by itself; this is Rewind's own path.
  try { SessionStore.forgetClosedTab?.(window, 0); } catch {}
  if (entry) await LimaBrowsingRewind.restoreEntries(window, [{ ...entry, folderId: null }]);
  const back = await until(() => withURL(`${B}/rewind-me`)[0] ?? live().find(item => item.linkedBrowser.currentURI.spec === `${B}/rewind-me`), 8000);
  out.restored = ctx(back);
  if (back) gBrowser.removeTab(back);
  // Read Later from a Work tab comes back in Work.
  const { LimaReading } = ChromeUtils.importESModule("resource://lima/LimaReading.sys.mjs");
  const reading = await load(`${A}/read-later`, work);
  await LimaReading.readLater(window, reading);
  await wait(500);
  await LimaContainerRules.loadReadLater();
  out.readLater = LimaContainerRules.readLaterContainer(`${A}/read-later`);
  return out;
});
"""


def check(result, problems, test, message):
    if not test:
        problems.append(f"{message}: {json.dumps(result)[:900]}")


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-container-rules-", dir="/tmp") as folder, \
            ThreadingHTTPServer(("127.0.0.1", 0), Site) as server, \
            ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as proxy:
        for each in (server, proxy):
            threading.Thread(target=each.serve_forever, daemon=True).start()
        port, proxy_port = server.server_port, proxy.server_port
        lima = Lima(app, Path(folder))
        problems = []
        try:
            lima.start()
            lima.send("WebDriver:SetWindowRect", {"width": 1200, "height": 800})

            def chrome(script, *args):
                result = run_script(lima.send, "chrome", script, [port, *args])
                print(json.dumps(result, indent=1))
                if isinstance(result, dict) and result.get("error"):
                    raise RuntimeError(result["error"])
                return result

            made = chrome(SETUP)
            check(made, problems, made["work"] and made["home"] and made["vault"] and made["rulesModule"] and made["chip"],
                  "Work, Home and the vault should exist with the rules module installed")
            work, home, vault = made["work"], made["home"], made["vault"]

            rules = chrome(RULES)
            check(rules, problems, rules["typed"]["ctx"] == work and rules["typed"]["copies"] == 1 and rules["typed"]["extra"] == 1 and rules["typed"]["folder"],
                  "I1: a typed address to a ruled site should open once, in Work's folder, with no blank tab left behind")
            check(rules, problems, rules["typed"]["toast"], "I1: the first routed page should say so once")
            check(rules, problems, rules["navigated"]["ctx"] == work and rules["navigated"]["originalKept"] and rules["navigated"]["copies"] == 1,
                  "I1: a page navigating to a ruled site should stay, with the ruled page in Work beside it")
            check(rules, problems, rules["path"] == {"inbox": home, "elsewhere": 0}, "I1: a path rule should cover its path only")
            check(rules, problems, rules["search"]["found"] and rules["search"]["ctx"] == work, "I1: Lima Search should follow site rules")
            check(rules, problems, rules["external"]["ctx"] == work and rules["external"]["copies"] == 1, "I1: a link from another app should follow site rules")
            check(rules, problems, 0 <= rules["bounce"]["opened"] <= 4 and rules["bounce"]["stable"], "I1: a redirect between two ruled sites should stop, not loop")

            apps = chrome(APPS)
            check(apps, problems, apps["chat"]["ctx"] == home and apps["chat"]["copies"] == 1, "I2: links from an app with a container rule should open in it")
            check(apps, problems, apps["mail"]["ctx"] == 0 and apps["mail"]["copies"] == 1 and (apps["mail"]["title"] or "").startswith("who:"),
                  "I2: links from other apps should load where they were going")
            check(apps, problems, apps["hook"], "I2: the routing hook should answer per app")

            # Settings → Browsing lists the rules.
            lima.send("Marionette:SetContext", {"value": "content"})
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=browsing"})
            listed = None
            for _ in range(60):
                listed = lima.send("WebDriver:ExecuteScript", {"script": "const card = document.querySelector('.container-settings'); return card && card.querySelector('.container-rules') ? card.textContent : null;", "args": []})["value"]
                if listed and "127.0.0.1" in listed:
                    break
                time.sleep(0.25)
            check({"listed": (listed or "")[:400]}, problems, listed and "127.0.0.1 → Work" in listed and "localhost/work → Home" in listed and "Example Chat" in listed,
                  "I1/I2: Settings → Browsing should list the site and app rules")
            # Settings → Data lists each container's storage.
            lima.send("WebDriver:Navigate", {"url": "about:lima?view=integrations&section=data"})
            stored = None
            for _ in range(60):
                stored = lima.send("WebDriver:ExecuteScript", {"script": "const node = document.querySelector('.container-storage'); return node && !node.closest('section').hidden ? node.textContent : null;", "args": []})["value"]
                if stored and "Work" in stored:
                    break
                time.sleep(0.25)
            check({"stored": (stored or "")[:300]}, problems, stored and "Work ·" in stored and "Vault ·" in stored,
                  "I7: Settings → Data should list storage by container")
            # The rest of the check signs in to 127.0.0.1 from other containers.
            chrome(COMMON + "run(async () => { LimaContainerRules.setRules([]); return true; });")

            learned = chrome(LEARNED)
            check(learned, problems, learned["shown"] and learned["label"] == "Work?", "I3: a learned chip should offer Work")
            check(learned, problems, learned["untouched"] == {"ctx": 0, "connected": True}, "I3: nothing should move without a click")
            check(learned, problems, learned["accepted"]["ctx"] == work and learned["accepted"]["originalGone"], "I3: the chip's click should reopen in Work")

            stay = chrome(STAY)
            check(stay, problems, stay["tint"]["attr"] == "blue" and stay["tint"]["shadow"] not in (None, "", "none"), "I6: the toolbar should take Work's tint")
            check(stay, problems, stay["searchChip"]["hidden"] is False and stay["searchChip"]["text"] == "Work · alice@corp" and stay["searchChip"]["color"] == "blue",
                  "I5: Lima Search should show Work's chip with its label")
            check(stay, problems, stay["fromSearch"] == work, "I4: a page opened from Search in a Work tab should stay in Work")
            check(stay, problems, stay["tabOrder"] == [True, True] or stay["tabOrder"][0] is True, "I4: Work's tabs should come first in Search")
            check(stay, problems, stay["split"] == work, "I4: split view from a Work tab should stay in Work")
            check(stay, problems, stay["mini"] == work, "I4: Mini Lima from a Work tab should stay in Work")
            check(stay, problems, stay["glance"] == work, "I4: Glance from a Work tab should stay in Work")
            site = stay["sitePanel"]
            check(stay, problems, site["text"] and site.get("chip") == "Work · alice@corp" and "Always open" in site["text"] and "Clear" in site["text"]
                  and "Vault" in site["options"], "I5/I1/I7: the site panel should show the chip, the rule choice (vault included) and Clear")
            check(stay, problems, stay["ctrl1"]["opened"] == 1 and stay["ctrl1"]["ctx"] == work, "I12: ⌃1 should open a tab in the first container")
            check(stay, problems, stay["command"] and stay["command"]["title"] == "New Tab in Work" and stay["command"]["shortcut"] == "⌃1"
                  and stay["fresh"] and stay["vaultCommand"] == "New Tab in Vault", "I12: ⌘K should have New Tab in each container")

            storage = chrome(STORAGE)
            check(storage, problems, storage["listed"].get("Work", 0) >= 1 and storage["listed"].get("Home", 0) >= 1 and storage["vaultListed"],
                  "I7: storage should list each container's sites, the vault included")
            check(storage, problems, storage["after"]["work"] == [] and storage["after"]["home"] == ["who"], "I7: clearing a site in Work should leave Home's")

            fresh = chrome(FRESH)
            check(fresh, problems, fresh["made"]["throwaway"] and fresh["cookie"] == ["who"], "I8: a fresh container should be made and usable")
            gone = fresh["gone"]
            check(fresh, problems, not gone["identity"] and not gone["cookie"] and not gone["folder"] and not gone["settings"] and gone["toast"],
                  "I8: closing its last tab should remove it, its folder and its cookies")

            SEEN.clear()
            policy = chrome(POLICY, proxy_port)
            check(policy, problems, policy["proxy"] == "proxied" and any("lima-proxy-check.invalid" in item for item in PROXIED),
                  "I9: Work's proxy should carry Work's requests")
            check(policy, problems, [home, 1] in policy["dns"] and [0, 0] in policy["dns"], "I9: Home's requests should carry its DNS mode, others not")
            pixels = [item for item in SEEN if item[1] == "/pixel"]
            tagged = lambda tag: [item for item in pixels if f"c={tag}" in item[3]]
            check({"pixels": pixels, **policy}, problems, tagged("strict") and not any(item[2] for item in tagged("strict"))
                  and policy["trackingCookies"]["strict"] == [] and "tracker" in policy["trackingCookies"]["standard"],
                  "I9: strict tracking should send no cookie to another site and let it set none, while standard keeps Firefox's behaviour")
            check({"pixels": pixels}, problems, not tagged("blocked") and tagged("open"),
                  "I9: strict blocking should stop the other site's pixel, which an ordinary tab loads")
            check(policy, problems, policy["forgetBefore"] == ["who"] and policy["forgetAfter"] == "cleared" and policy["forgetHome"] == ["who"],
                  "I9: Forget on Close for Work should clear Work's cookies only")

            passwords = chrome(PASSWORDS)
            check(passwords, problems, passwords["tags"].get("worker") == [work] and passwords["tags"].get("homebody") == [home],
                  "I10: logins should be tagged with the container they were saved or set for")
            check(passwords, problems, passwords["fill"] == {"work": ["worker"], "home": ["homebody"], "plain": ["anyone"]},
                  "I10: a sign-in form should fill only its container's logins (or untagged ones)")

            chrome(TYPED_OPEN)
            lima.send("Marionette:SetContext", {"value": "content"})
            handles = lima.send("WebDriver:GetWindowHandles", {})
            for handle in (handles if isinstance(handles, list) else handles.get("value", [])):
                lima.send("WebDriver:SwitchToWindow", {"handle": handle})
                if lima.send("WebDriver:GetCurrentURL", {})["value"].endswith("/form"):
                    break
            element = lima.send("WebDriver:FindElement", {"using": "css selector", "value": "#note"})["value"]
            element_id = next(iter(element.values()))
            lima.send("WebDriver:ElementSendKeys", {"id": element_id, "text": "a draft I care about"})
            time.sleep(1.5)
            typed = chrome(TYPED_MOVE)
            check(typed, problems, typed["toast"] and typed["kept"]["connected"] and typed["kept"]["ctx"] == 0 and not typed["kept"]["inWork"],
                  "I11: moving a page with typed text should ask first and put it back")
            check(typed, problems, typed["copy"]["ctx"] == work and typed["copy"]["original"], "I11: Open a Copy should keep the original with its text")

            setup = chrome(SETUP_FILE)
            check(setup, problems, setup["names"] == ["Home", "Vault", "Work"] and setup["vault"] == "Vault" and not setup["leaks"] and setup["rules"] >= 2,
                  "I13: the setup should list containers and rules and nothing else")
            check(setup, problems, setup["imported"]["created"] == 1 and setup["travel"] == {"label": "trips", "color": "orange", "rule": True}
                  and setup["workName"] == "Work 2026" and setup["folderName"] == "Work 2026", "I13: importing should rename, make and map rules")
            check(setup, problems, setup["vaultInList"], "the vault should count as a container")

            restore = chrome(RESTORE)
            check(restore, problems, restore["recorded"] == home and restore["restored"] == home, "I14: Rewind should bring a page back in its container")
            check(restore, problems, restore["readLater"] == work, "I14: Read Later should remember the container")

            if problems:
                raise RuntimeError("\n".join(problems))
            print("Container rules, routing, per-container settings, passwords, storage, throwaways, the setup file and restores all kept to their containers.")
        finally:
            server.shutdown()
            proxy.shutdown()
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
