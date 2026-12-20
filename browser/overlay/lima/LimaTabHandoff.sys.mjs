/* Send Tabs to Your Macs: hand a tab or a whole folder to another Mac
 * nearby, peer to peer (the runtime's TabHandoff.swift: Multipeer
 * Connectivity with encryption required, signed and sealed messages, Macs
 * paired once with a code both show).
 *
 * Off until you turn it on (Settings → Browsing → Send Tabs to Your Macs).
 * A tab sends its address, title, scroll position and form contents
 * (SessionStore's), and its container's name; the other Mac shows "Sam's
 * MacBook sent 3 tabs" with Open, and opens them where they were, in the
 * container of the same name if it has one. Never from private windows.
 * macOS asks once for Local Network access the first time it's on.
 *
 * Tabs open on your other Macs (Settings → Sync → "Show tabs in use on your
 * other Macs", on once your Macs are paired): this Mac tells your others,
 * sealed through Lima's relay, which pages it has open and which is in
 * front; a tab another Mac is using shows a small lock, and opening it here
 * offers Take Over, which brings the page with its scroll position and form
 * contents and leaves the other Mac's copy unloaded. The rules are in
 * ui/tab-elsewhere.sys.mjs. Never private windows; never a tab in a call. */

import { handoffWords, itemFromTabState, tabStateFromItem } from "resource://lima/ui/page-parts.sys.mjs";
import { ANSWER_MS, answerTakeOver, elsewhereWords, inUseElsewhere, presenceKey, presenceTabs, takeableTabs } from "resource://lima/ui/tab-elsewhere.sys.mjs";
import { registerSidebarAction } from "resource://lima/LimaSidebarActions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  LimaZen: "resource://lima/LimaZenAdapter.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  showSidebarNotice: "resource://lima/LimaSidebar.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

export const SETTINGS_URL = "about:lima?view=integrations&section=browsing";
const state = { started: false, status: null, received: [], pairRequests: [], opened: [], scrolled: [] };
const LIVE_PREF = "lima.sync.liveTabs";
const LIVE_AFTER_MS = 1500;
/** Tabs in use on your other Macs: what they said, what's marked here, and Take Overs under way. */
const live = { sent: "", macs: [], marks: new Map(), handedOff: new Map(), settled: new Map(), waiting: new Map(), offered: new Map(), timer: null,
  log: [] };

function log(message) {
  Services.console.logStringMessage(`[lima] tab handoff: ${message}`);
}

const frontWindow = () => lazy.BrowserWindowTracker.getOrderedWindows({ private: false })
  .find(win => !win.closed && !win.limaMini && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) ?? null;

const containerLabel = id => {
  if (!id) return "";
  try { return lazy.ContextualIdentityService.getUserContextLabel(id) || ""; } catch { return ""; }
};

/** The container called `name` on this Mac, or 0. */
export function containerNamed(name) {
  const wanted = String(name ?? "").trim().toLowerCase();
  if (!wanted) return 0;
  const match = lazy.ContextualIdentityService.getPublicIdentities()
    .find(identity => containerLabel(identity.userContextId).trim().toLowerCase() === wanted);
  return match?.userContextId ?? 0;
}

const webTab = tab => /^https?:/.test(lazy.tabURL(tab) ?? "");

export const LimaTabHandoff = {
  /** Once, at the first window: the runtime's events and the menus. */
  start() {
    if (state.started) return;
    state.started = true;
    lazy.LimaBridge.onEvent(({ event, data }) => {
      try { this.event(event, data); } catch (error) { log(`${event}: ${error}`); }
    });
    this.startLive();
    this.refresh().catch(() => {});
    registerSidebarAction({ id: "handoff-tab", kinds: ["tab"], section: 60, icon: "send",
      label: (win, tab) => tab.multiselected ? "Send Tabs to Mac" : "Send to Mac",
      when: (win, tab) => !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && webTab(tab) && this.paired().length > 0,
      submenu: (win, tab) => this.paired().map(peer => ({ label: peer.nearby ? peer.name : `${peer.name} (not nearby)`,
        run: () => this.sendTabs(win, this.contextTabs(win, tab), peer.id).catch(error => this.failed(win, error)) })),
      run: () => {} });
    registerSidebarAction({ id: "handoff-folder", kinds: ["tab"], section: 60, icon: "folder",
      label: "Send Folder to Mac",
      when: (win, tab) => !lazy.PrivateBrowsingUtils.isWindowPrivate(win) && !!tab.group?.isZenFolder && this.paired().length > 0,
      submenu: (win, tab) => this.paired().map(peer => ({ label: peer.nearby ? peer.name : `${peer.name} (not nearby)`,
        run: () => this.sendFolder(win, tab.group, peer.id).catch(error => this.failed(win, error)) })),
      run: () => {} });
    const peerForm = () => ({ type: "object", required: ["peer"], properties: {
      peer: { title: "Mac", oneOf: this.paired().map(peer => ({ const: peer.id, title: peer.name })), default: this.paired().find(peer => peer.nearby)?.id } } });
    const ready = ctx => !!ctx?.win && !lazy.PrivateBrowsingUtils.isWindowPrivate(ctx.win) && this.paired().length > 0;
    lazy.LimaCommands.registerAll([
      { id: "handoff-send-tab", title: "Send Tab to Another Mac", description: "This tab, where it is, to a Mac you've paired",
        icon: "send", group: "Tabs", aliases: ["handoff", "send to mac", "send tab", "other mac", "continue on"],
        available: ctx => ready(ctx) && webTab(ctx.win.gBrowser.selectedTab), form: peerForm,
        run: async (ctx, values) => ({ notice: await this.sendTabs(ctx.win, this.contextTabs(ctx.win, ctx.win.gBrowser.selectedTab), values.peer) }) },
      { id: "handoff-send-folder", title: "Send Folder to Another Mac", description: "This tab's whole folder, to a Mac you've paired",
        icon: "folder", group: "Tabs", aliases: ["handoff folder", "send folder", "send to mac"],
        available: ctx => ready(ctx) && !!ctx.win.gBrowser.selectedTab.group?.isZenFolder, form: peerForm,
        run: async (ctx, values) => ({ notice: await this.sendFolder(ctx.win, ctx.win.gBrowser.selectedTab.group, values.peer) }) },
      { id: "handoff-take-over", title: "Take Over Tab from Another Mac", description: "The page in front on another Mac, here where you left off",
        icon: "send", group: "Tabs", aliases: ["take over", "continue", "other mac", "handoff", "in use"],
        available: ctx => !!ctx?.win && !lazy.PrivateBrowsingUtils.isWindowPrivate(ctx.win) && takeableTabs(this.localPresence(), live.macs).length > 0,
        form: () => ({ type: "object", required: ["page"], properties: { page: { title: "Page",
          oneOf: takeableTabs(this.localPresence(), live.macs).map((tab, index) => ({ const: String(index), title: `${tab.title || tab.url} — ${tab.name}` })), default: "0" } } }),
        run: async (ctx, values) => {
          const tab = takeableTabs(this.localPresence(), live.macs)[Number(values.page) || 0];
          if (!tab) return { notice: "That page isn't in front on your other Mac any more." };
          const opened = ctx.win.gBrowser.addTab(tab.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), createLazyBrowser: true,
            lazyTabTitle: tab.title || tab.url });
          ctx.win.gBrowser.selectedTab = opened;
          return { notice: await this.takeOver(ctx.win, opened, { device: tab.device, name: tab.name }) };
        } },
      { id: "handoff-settings", title: "Send Tabs to Your Macs", description: "Pair a Mac nearby and turn sending tabs on or off",
        icon: "send", group: "Settings", aliases: ["handoff", "pair mac", "other mac", "multipeer", "send tabs"], available: ctx => !!ctx?.win,
        run: ctx => { lazy.LimaTabs.openOrFocus(ctx.win, SETTINGS_URL); } },
    ]);
  },

  failed(win, error) {
    lazy.showSidebarNotice(win, { title: "Not sent", detail: String(error?.message ?? error), tone: "bad" });
  },

  async refresh() {
    state.status = await lazy.LimaBridge.request("handoff.status");
    return state.status;
  },

  /** Paired Macs, from the last status: [{ id, name, nearby }]. */
  paired() {
    return state.status?.enabled ? state.status.paired ?? [] : [];
  },

  event(event, data) {
    if (event === "host.connected") { this.refresh().catch(() => {}); this.publishLiveSoon(); return; }
    if (event === "sync.remote") {
      if (data?.what === "tabs") this.refreshOthers().catch(() => {});
      else if (data?.what === "message") this.readInbox().catch(error => log(`inbox: ${error}`));
      return;
    }
    if (!event?.startsWith("handoff.")) return;
    const win = frontWindow();
    switch (event) {
      case "handoff.changed": state.status = data; break;
      case "handoff.pairRequest":
        state.pairRequests.push(data);
        if (win) lazy.showSidebarNotice(win, { title: `Pair with ${data.name}?`, detail: `Check that ${data.name} shows ${data.code}`, duration: 60_000,
          actions: [["Pair", () => this.answer(data.peer, true)], ["Not Now", () => this.answer(data.peer, false)]] });
        break;
      case "handoff.paired":
        this.refresh().catch(() => {});
        if (win) lazy.showSidebarNotice(win, { title: `Paired with ${data.name}`, detail: "Right-click a tab → Send to Mac" });
        break;
      case "handoff.pairDeclined":
        if (win) lazy.showSidebarNotice(win, { title: `${data.name} didn't pair`, tone: "bad" });
        break;
      case "handoff.received": this.received(data); break;
    }
  },

  async answer(peer, accept) {
    const result = await lazy.LimaBridge.request("handoff.answerPair", { peer, accept });
    await this.refresh();
    return result;
  },

  /** Another Mac sent tabs: say so, and open them on Open. */
  received({ name, tabs }) {
    state.received.push({ name, tabs, at: Date.now() });
    const win = frontWindow();
    if (!win || !tabs?.items?.length) return;
    const title = handoffWords(name, tabs.items.length, tabs.folder);
    lazy.showSidebarNotice(win, { title, detail: tabs.items.length === 1 ? tabs.items[0].title || tabs.items[0].url : tabs.items.map(item => item.title).filter(Boolean).slice(0, 3).join(", "),
      duration: 30_000, actions: [["Open", () => this.open(frontWindow() ?? win, tabs)]] });
  },

  /** Opens sent tabs where they were: scroll, form contents, container. */
  open(win, tabs) {
    const opened = [];
    for (const item of tabs.items ?? []) {
      if (!/^https?:/.test(item.url ?? "")) continue;
      const userContextId = containerNamed(item.container);
      const tab = win.gBrowser.addTab(item.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        userContextId, inBackground: opened.length > 0, createLazyBrowser: true, lazyTabTitle: item.title || item.url });
      lazy.SessionStore.setTabState(tab, tabStateFromItem(item, userContextId));
      opened.push(tab);
    }
    if (!opened.length) return [];
    this.restoreScroll(win, opened, tabs.items);
    if (tabs.folder && opened.length > 1 && win.gZenFolders) {
      try { win.gZenFolders.createFolder(opened, { label: tabs.folder, workspaceId: lazy.LimaZen.activeSpaceId(win) }); } catch (error) { log(`folder: ${error}`); }
    }
    win.gBrowser.selectedTab = opened[0];
    state.opened.push(...opened);
    return opened;
  },

  /** SessionStore puts a page back where it was scrolled; where it didn't
   * (a page that lays out late), the page scrolls there once it loads. */
  restoreScroll(win, opened, items) {
    const want = new Map();
    opened.forEach((tab, index) => {
      const match = /^(\d+),(\d+)$/.exec(items[index]?.scroll ?? "");
      if (match && (+match[1] || +match[2])) want.set(tab, { x: +match[1], y: +match[2] });
    });
    if (!want.size) return;
    const { actorOf } = ChromeUtils.importESModule("resource://lima/LimaPageParts.sys.mjs");
    const listener = {
      onStateChange(browser, progress, request, flags) {
        const tab = win.gBrowser.getTabForBrowser(browser);
        const at = want.get(tab);
        if (!at || !progress.isTopLevel || !(flags & Ci.nsIWebProgressListener.STATE_STOP) || !(flags & Ci.nsIWebProgressListener.STATE_IS_WINDOW)) return;
        if (!/^https?:/.test(browser.currentURI?.spec ?? "")) return;
        want.delete(tab);
        state.scrolled.push(at);
        // Once the page's actor is there (a few tries while it starts).
        const attempt = tries => {
          const actor = actorOf(browser);
          if (actor) actor.sendQuery("page:scroll", at).catch(error => log(`scroll: ${error}`));
          else if (tries > 0) win.setTimeout(() => attempt(tries - 1), 200);
        };
        win.setTimeout(() => attempt(15), 100);
        if (!want.size) stop();
      },
    };
    const stop = () => { try { win.gBrowser.removeTabsProgressListener(listener); } catch {} };
    win.gBrowser.addTabsProgressListener(listener);
    // Tabs never opened within the hour keep SessionStore's own restore.
    win.setTimeout(stop, 3600_000);
  },

  /** The tabs a right-click means: the selection when it includes `tab`. */
  contextTabs(win, tab) {
    const selected = tab.multiselected ? win.gBrowser.selectedTabs : [tab];
    return selected.filter(webTab);
  },

  /** What tabs send: SessionStore's page, scroll, form data, and container. */
  itemsFor(tabs) {
    const items = [];
    for (const tab of tabs) {
      let saved = null;
      try { saved = JSON.parse(lazy.SessionStore.getTabState(tab)); } catch {}
      let item = saved && itemFromTabState(saved, containerLabel(tab.userContextId));
      // A page that just loaded may not be in SessionStore's state yet.
      if (!item && webTab(tab)) {
        item = { url: lazy.tabURL(tab), title: String(tab.label ?? "").slice(0, 300) };
        if (tab.userContextId) item.container = containerLabel(tab.userContextId);
      }
      if (item) items.push(item);
    }
    return items;
  },

  async sendTabs(win, tabs, peer, folder = "") {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows don't send tabs.");
    const items = this.itemsFor(tabs);
    if (!items.length) throw new Error("Only web pages can be sent.");
    const { sent } = await lazy.LimaBridge.request("handoff.send", { peer, tabs: { sender: "", folder: folder || null, items } });
    const name = this.paired().find(item => item.id === peer)?.name ?? "your Mac";
    const words = folder ? `Sent ${folder} to ${name}` : `Sent ${sent === 1 ? "1 tab" : `${sent} tabs`} to ${name}`;
    lazy.showSidebarNotice(win, { title: words });
    return words;
  },

  async sendFolder(win, folder, peer) {
    if (!folder?.isZenFolder) throw new Error("That tab isn't in a folder.");
    const tabs = (folder.tabs ?? []).filter(tab => !tab.hasAttribute("zen-empty-tab") && webTab(tab));
    return this.sendTabs(win, tabs, peer, folder.label || "Folder");
  },

  /** Settings → Browsing → Send Tabs to Your Macs (the "handoff" request). */
  async handle(win, { action = "status", peer = "", enabled = false, accept = false } = {}) {
    let code = null;
    if (action === "enable") state.status = await lazy.LimaBridge.request("handoff.setEnabled", { enabled: !!enabled });
    else if (action === "pair") code = (await lazy.LimaBridge.request("handoff.pair", { peer })).code;
    else if (action === "answer") await this.answer(peer, !!accept);
    else if (action === "forget") await lazy.LimaBridge.request("handoff.forget", { peer });
    const status = await this.refresh();
    return { ...status, code, note: "Macs nearby on the same network see each other while Lima is open on both and this is on. Tabs go straight from Mac to Mac, encrypted; no server or account is involved." };
  },

  // MARK: Tabs in use on your other Macs, and Take Over

  liveOn() { return Services.prefs.getBoolPref(LIVE_PREF, true); },

  startLive() {
    const watch = win => {
      if (!win?.gBrowser || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaLiveTabs) return;
      win.limaLiveTabs = true;
      const soon = () => this.publishLiveSoon();
      for (const type of ["TabOpen", "TabClose", "TabAttrModified"]) win.gBrowser.tabContainer.addEventListener(type, soon);
      win.gBrowser.tabContainer.addEventListener("TabSelect", event => { soon(); this.offer(win, event.target); });
      win.gBrowser.addTabsProgressListener({ onLocationChange(browser, progress) { if (progress.isTopLevel) soon(); } });
      win.addEventListener("activate", soon);
    };
    for (const win of Services.wm.getEnumerator("navigator:browser")) watch(win);
    Services.obs.addObserver(subject => watch(subject), "browser-delayed-startup-finished");
    Services.prefs.addObserver(LIVE_PREF, () => { this.publishLive().catch(() => {}); this.refreshOthers().catch(() => {}); });
    this.publishLiveSoon();
    this.refreshOthers().catch(() => {});
    this.readInbox().catch(() => {});
  },

  /** This Mac's open web pages (never private windows), the front window's selected tab as in front. */
  localPresence() {
    const front = frontWindow();
    const tabs = [];
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaMini) continue;
      for (const tab of win.gBrowser.tabs) {
        if (tab.closing) continue;
        tabs.push({ url: lazy.tabURL(tab) ?? "", title: tab.label ?? "", selected: win === front && tab === win.gBrowser.selectedTab, used: tab.lastAccessed || 0 });
      }
    }
    return presenceTabs(tabs, { handedOff: live.handedOff });
  },

  publishLiveSoon() {
    const win = frontWindow();
    if (!win) return;
    win.clearTimeout(live.timer);
    live.timer = win.setTimeout(() => { this.publishLive().catch(() => {}); }, LIVE_AFTER_MS);
  },

  async publishLive() {
    const tabs = this.liveOn() ? this.localPresence() : [];
    const active = !!Services.focus.activeWindow;
    // Only what changed goes (titles settling while a page loads don't).
    const sent = JSON.stringify([active, tabs.map(tab => [tab.key, tab.selected])]);
    if (sent !== live.sent) {
      // Not paired: the runtime says so, and nothing leaves this Mac.
      const result = await lazy.LimaBridge.request("sync.tabs.publish", { tabs, active }).catch(() => null);
      if (result) live.sent = sent;
    }
    this.mark();
  },

  async refreshOthers() {
    if (!this.liveOn()) { live.macs = []; this.mark(); return; }
    const answer = await lazy.LimaBridge.request("sync.tabs.others").catch(() => null);
    live.macs = answer?.macs ?? [];
    this.mark();
  },

  /** Marks the tabs here another Mac is using: a small lock and its name. */
  mark() {
    live.marks = this.liveOn() ? inUseElsewhere(this.localPresence(), live.macs, { settled: live.settled }) : new Map();
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) continue;
      for (const tab of win.gBrowser.tabs) {
        const info = live.marks.get(presenceKey(lazy.tabURL(tab)));
        if (info) tab.setAttribute("lima-elsewhere", info.name); else tab.removeAttribute("lima-elsewhere");
      }
    }
  },

  /** Opening a tab another Mac is using offers Take Over, once per lock. */
  offer(win, tab) {
    const key = presenceKey(lazy.tabURL(tab));
    const info = key && live.marks.get(key);
    if (!info || live.offered.get(key) === info.used) return;
    live.offered.set(key, info.used);
    const words = elsewhereWords(info.name);
    lazy.showSidebarNotice(win, { ...words, duration: 20_000, actions: [["Take Over", () => this.takeOver(win, tab).catch(error => this.failed(win, error))]] });
  },

  /** Asks the Mac using this page to hand it over, then opens it here
   * where that Mac left off. */
  async takeOver(win, tab, target = null) {
    const key = presenceKey(lazy.tabURL(tab));
    const info = target ?? (key && live.marks.get(key));
    if (!key || !info) throw new Error("That page isn't open on another Mac.");
    const answer = new Promise(resolve => {
      live.waiting.set(key, resolve);
      win.setTimeout(() => { if (live.waiting.get(key) === resolve) { live.waiting.delete(key); resolve(null); } }, ANSWER_MS);
    });
    await lazy.LimaBridge.request("sync.message.send", { to: info.device, type: "takeover-request", body: { key, url: lazy.tabURL(tab) } });
    // The answer may already be waiting if the push came quickly.
    this.readInbox().catch(() => {});
    const message = await answer;
    live.settled.set(key, Date.now());
    live.log.push({ key, answer: message?.type ?? "none" });
    let words;
    if (message?.type === "takeover-state" && message.body?.item?.url) {
      lazy.SessionStore.setTabState(tab, tabStateFromItem(message.body.item, tab.userContextId || 0));
      this.restoreScroll(win, [tab], [message.body.item]);
      win.gBrowser.selectedTab = tab;
      words = `Took over from ${info.name}`;
    } else if (message?.type === "takeover-refused") {
      words = `${info.name} kept it: ${message.body?.reason ?? "it said no"}`;
    } else {
      words = `${info.name} didn't answer. The page here is as it was.`;
    }
    this.mark();
    this.publishLive().catch(() => {});
    lazy.showSidebarNotice(win, { title: words, tone: message?.type === "takeover-state" ? undefined : "bad" });
    return words;
  },

  async readInbox() {
    const answer = await lazy.LimaBridge.request("sync.message.inbox").catch(() => null);
    for (const message of answer?.messages ?? []) {
      const key = message.body?.key;
      if (message.type === "takeover-request") await this.handOver(message);
      else if (key && live.waiting.has(key)) { const resolve = live.waiting.get(key); live.waiting.delete(key); resolve(message); }
    }
  },

  /** Another Mac asked for a page open here: send its state, unless it's
   * in a call, and stop counting it as in use here. */
  async handOver(message) {
    const key = message.body?.key;
    let found = null, win = null;
    for (const candidate of Services.wm.getEnumerator("navigator:browser")) {
      if (candidate.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(candidate)) continue;
      const tab = [...candidate.gBrowser.tabs].find(item => !item.closing && presenceKey(lazy.tabURL(item)) === key);
      if (tab) { found = tab; win = candidate; break; }
    }
    const reply = answerTakeOver(message.body, found && { inCall: !!lazy.callProtection(found), item: this.itemsFor([found])[0] });
    await lazy.LimaBridge.request("sync.message.send", { to: message.from, type: reply.type, body: reply.body });
    live.log.push({ key, handed: reply.type });
    if (reply.type !== "takeover-state") return;
    live.handedOff.set(key, Date.now());
    live.settled.set(key, Date.now());
    if (found !== win.gBrowser.selectedTab) { try { win.gBrowser.discardBrowser(found); } catch {} }
    this.publishLive().catch(() => {});
    lazy.showSidebarNotice(win, { title: `Continued on ${message.name ?? "your other Mac"}`, detail: found.label || lazy.tabURL(found) });
  },

  /** For tests. */
  debug() { return { status: state.status, received: state.received, pairRequests: state.pairRequests, opened: state.opened.length, scrolled: state.scrolled,
    live: { macs: live.macs, marks: [...live.marks], log: live.log, handedOff: [...live.handedOff.keys()] } }; },
};
