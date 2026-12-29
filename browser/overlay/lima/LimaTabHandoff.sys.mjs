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
 * front; a tab another Mac is using shows a small lock, and here it's view
 * only (view-only.css, LimaViewOnlyChild): the page stays sharp, with a
 * thin frame; clicks and typing are kept out, and a bar across the top says
 * which Mac has it, with Take Over.
 *
 * A view-only page follows the Mac that holds it, live: this Mac says in
 * its open tabs that it's viewing the page (`viewing`), and the Mac holding
 * it then sends where the page is scrolled to and the fields you changed
 * there (never passwords, card numbers or one-time codes), sealed, as one
 * state on the relay's "view" channel (sync.view.publish), at most every
 * VIEW_EVERY_MS; each Mac viewing it reads it when the relay says it
 * changed (sync.view.others) and puts it in the page. Only while someone
 * views it; nothing is sent otherwise.
 *
 * The first click or key press in a view-only page takes it over (that click
 * never reaches the page), as Take Over does: the page stays as it is here,
 * already where the other Mac left off, and becomes live; the other Mac's
 * copy turns view only, saying who took it, with Take Back, and follows
 * this one. The rules are in ui/tab-elsewhere.sys.mjs. Never private
 * windows, never the vault; never a tab in a call. */

import { handoffWords, itemFromTabState, tabStateFromItem } from "resource://lima/ui/page-parts.sys.mjs";
import { ANSWER_MS, answerTakeOver, IN_USE_MS, inUseElsewhere, newerView, presenceKey, presenceTabs, SETTLE_MS, takeableTabs, VIEW_EVERY_MS,
  viewActivity, viewFields, viewOnlyWords, viewPresence, viewWatchers } from "resource://lima/ui/tab-elsewhere.sys.mjs";
import { MOTION } from "resource://lima/LimaSidebarMotion.sys.mjs";
import { phonesHeard } from "resource://lima/ui/phone-tabs.sys.mjs";
import { registerSidebarAction } from "resource://lima/LimaSidebarActions.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  ContextualIdentityService: "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaPhoneTabs: "resource://lima/LimaPhoneTabs.sys.mjs",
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
/** Tabs opening, closing and titles loading settle first; a new page in
 * front goes at once (a burst of select and location change is one). */
const LIVE_AFTER_MS = 1500;
const LIVE_FRONT_MS = 60;
const VIEW_ACTOR = "LimaViewOnly";
const VIEW_KEY = "lima.viewOnly";
const WATCH_KEY = "lima.viewWatch";
/** A view-only page loads again at most this often while the one it follows changes. */
const FRESHEN_MS = 5000;
/** How long the bar says what the other Mac is doing, and its pointer stays, after the last word. */
const DOING_MS = 1600;
const PRESENCE_MS = 6000;
const VIEW_SHEET = "resource://lima/view-only.css";
const reducedMotion = win => win.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Tabs in use on your other Macs: what they said, what's marked here, the
 * page in front and since when, pages this Mac took over or handed off,
 * Take Overs under way, and the view-only pages' bars. */
const live = { sent: "", macs: [], me: "", asked: 0, marks: new Map(), handedOff: new Map(), took: new Map(), front: { tab: null, key: null, since: 0 }, waiting: new Map(),
  views: new Map(), shared: "", actor: false, timer: null, due: 0, expiry: null, publishing: false, again: false, log: [], timing: [], nudged: 0, freshened: 0,
  // The page this Mac holds while another Mac follows it, and what they sent.
  watch: null, watchShared: "", viewAsked: 0, viewStates: [], viewLog: [], sentViews: 0 };

function vaultId() {
  try { return ChromeUtils.importESModule("resource://lima/LimaVault.sys.mjs").LimaVault.id || 0; } catch { return 0; }
}
const inVault = tab => { const vault = vaultId(); return !!vault && tab?.userContextId === vault; };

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
    lazy.LimaPhoneTabs.start();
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
      else if (data?.what === "view") { if (live.views.size) this.readViews().catch(error => log(`view: ${error}`)); }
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
      // What's in front changed: your other Macs hear at once, and this Mac
      // shows at once whether the page in front is in use elsewhere.
      const front = () => { this.noteFront(); this.publishLiveSoon(true); this.mark(); };
      for (const type of ["TabOpen", "TabClose", "TabAttrModified"]) win.gBrowser.tabContainer.addEventListener(type, soon);
      win.gBrowser.tabContainer.addEventListener("TabSelect", front);
      win.gBrowser.tabContainer.addEventListener("TabBrowserInserted", () => { if (live.marks.size) this.syncViews(); });
      win.gBrowser.addTabsProgressListener({ onLocationChange: (browser, progress) => {
        if (!progress.isTopLevel) return;
        if (browser === win.gBrowser.selectedBrowser) front(); else soon();
      } });
      win.addEventListener("activate", front);
      // Leaving Lima says so at once (`active` false, a new `at`), so a paired
      // iPhone's Continue from your Mac knows when you left the page.
      win.addEventListener("deactivate", () => this.publishLiveSoon(true));
    };
    for (const win of Services.wm.getEnumerator("navigator:browser")) watch(win);
    Services.obs.addObserver(subject => watch(subject), "browser-delayed-startup-finished");
    Services.prefs.addObserver(LIVE_PREF, () => { this.publishLive().catch(() => {}); this.refreshOthers().catch(() => {}); });
    this.publishLiveSoon();
    this.refreshOthers().catch(() => {});
    this.readInbox().catch(() => {});
  },

  /** The page in front of the front window, and since when: a page's claim
   * starts when it comes to front (another tab, or another page in the same
   * tab), and a Take Over lasts while it stays. */
  noteFront() {
    const win = frontWindow();
    const tab = win?.gBrowser?.selectedTab ?? null;
    const key = tab ? presenceKey(lazy.tabURL(tab)) : null;
    if (live.front.tab === tab && live.front.key === key) return live.front;
    for (const taken of [...live.took.keys()]) if (taken !== key) live.took.delete(taken);
    live.front = { tab, key, since: Date.now() };
    return live.front;
  },

  /** This Mac's open web pages (never private windows), the front window's selected tab as in front. */
  localPresence() {
    const front = frontWindow();
    const { tab: frontTab, since } = this.noteFront();
    const tabs = [];
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || win.limaMini) continue;
      for (const tab of win.gBrowser.tabs) {
        if (tab.closing) continue;
        const selected = win === front && tab === frontTab;
        const url = lazy.tabURL(tab) ?? "";
        tabs.push({ url, title: tab.label ?? "", selected, used: tab.lastAccessed || 0, since: selected ? since : 0,
          took: selected ? live.took.get(presenceKey(url)) ?? 0 : 0,
          // In front here and view only: the Mac holding it sends its live view.
          viewing: win === front && tab === frontTab && !!tab.linkedBrowser && live.views.has(tab.linkedBrowser) && !inVault(tab) });
      }
    }
    return presenceTabs(tabs, { handedOff: live.handedOff });
  },

  /** Publishes soon: at once (`fast`, a new page in front) or after things
   * settle (tabs opening, closing, titles loading). An earlier publish
   * already coming covers a later one. */
  publishLiveSoon(fast = false) {
    const win = frontWindow();
    if (!win) return;
    const delay = fast ? LIVE_FRONT_MS : LIVE_AFTER_MS;
    const due = Date.now() + delay;
    if (live.timer && live.due <= due) return;
    win.clearTimeout(live.timer);
    live.due = due;
    live.timer = win.setTimeout(() => { live.timer = null; live.due = 0; this.publishLive().catch(() => {}); }, delay);
  },

  async publishLive() {
    if (live.publishing) { live.again = true; return; }
    live.publishing = true;
    try {
      const tabs = this.liveOn() ? this.localPresence() : [];
      const active = !!Services.focus.activeWindow;
      // Only what changed goes (titles settling while a page loads don't).
      const sent = JSON.stringify([active, tabs.map(tab => [tab.key, tab.selected, tab.since, tab.took, tab.viewing])]);
      if (sent !== live.sent) {
        // Not paired: the runtime says so, and nothing leaves this Mac.
        const at = Date.now();
        const result = await lazy.LimaBridge.request("sync.tabs.publish", { tabs, active }).catch(() => null);
        if (result) { live.sent = sent; live.timing.push({ publish: Date.now() - at }); }
      }
      this.mark();
    } finally {
      live.publishing = false;
      if (live.again) { live.again = false; this.publishLive().catch(() => {}); }
    }
  },

  async refreshOthers() {
    if (!this.liveOn()) { live.macs = []; this.mark(); return; }
    // Pushes can cross: only the latest read's answer counts.
    const asked = ++live.asked;
    const answer = await lazy.LimaBridge.request("sync.tabs.others").catch(() => null);
    if (asked !== live.asked) return;
    live.macs = answer?.macs ?? [];
    if (answer?.me) live.me = answer.me;
    // A paired iPhone showing its tabs here gets its container the first time.
    try { lazy.LimaPhoneTabs.heard(phonesHeard(live.macs)); } catch (error) { log(`phone: ${error}`); }
    this.mark();
  },

  /** Marks the tabs here another Mac holds (a small lock and its name) and
   * makes them view only. */
  mark() {
    const now = Date.now();
    for (const [key, handed] of live.handedOff) if (now - handed.at > IN_USE_MS) live.handedOff.delete(key);
    live.marks = this.liveOn() ? inUseElsewhere(this.localPresence(), live.macs, { now, handedOff: live.handedOff, device: live.me }) : new Map();
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) continue;
      for (const tab of win.gBrowser.tabs) {
        const info = live.marks.get(presenceKey(lazy.tabURL(tab)));
        if (info) tab.setAttribute("lima-elsewhere", info.name); else tab.removeAttribute("lima-elsewhere");
      }
    }
    this.syncViews();
    try { this.updateWatch(now); } catch (error) { log(`watch: ${error}`); }
    this.expireLater(now);
  },

  /** While a page is marked, one timer for when that Mac's word goes stale
   * (nothing runs while nothing is marked). */
  expireLater(now) {
    const win = frontWindow();
    if (!win) return;
    win.clearTimeout(live.expiry);
    live.expiry = null;
    if (!live.marks.size) return;
    let next = Infinity;
    for (const mac of live.macs) if (mac.tabs?.some(tab => tab.selected && live.marks.get(tab.key)?.device === mac.device)) next = Math.min(next, (Number(mac.at) || 0) + IN_USE_MS);
    for (const [key, handed] of live.handedOff) if (live.marks.get(key)?.device === handed.device) next = Math.min(next, handed.at + SETTLE_MS);
    if (next === Infinity) return;
    live.expiry = win.setTimeout(() => this.mark(), Math.max(1000, next - now + 50));
  },

  // MARK: View only

  /** Every loaded tab another Mac holds is view only, with the edge and the
   * bar on its page; the rest are as they always are. Never a private
   * window's tab, never a tab in a call. */
  syncViews() {
    const wanted = new Map();
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(win) || !win.gBrowser) continue;
      for (const tab of win.gBrowser.tabs) {
        const info = live.marks.get(presenceKey(lazy.tabURL(tab)));
        const browser = tab.linkedBrowser;
        if (!info || tab.closing || !tab.linkedPanel || !browser?.parentNode || lazy.callProtection(tab)) continue;
        wanted.set(browser, { win, tab, info });
      }
    }
    for (const [browser, view] of live.views) {
      const want = wanted.get(browser);
      if (!want || view.key !== presenceKey(lazy.tabURL(want.tab))) { if (view.phase !== "taking") this.removeView(browser); }
    }
    for (const [browser, { win, tab, info }] of wanted) this.showView(win, tab, browser, info);
    this.shareViews();
  },

  showView(win, tab, browser, info) {
    const key = presenceKey(lazy.tabURL(tab));
    let view = live.views.get(browser);
    let made = false;
    if (!view) {
      view = this.buildView(win, browser);
      live.views.set(browser, view);
      view.phase = "";
      made = true;
    }
    view.tab = tab;
    view.key = key;
    // A step under way, or its answer, stays until you act or the lock moves.
    const settledPhase = info.taken ? "taken" : "held";
    const sameMac = view.device === info.device;
    if (!(sameMac && ["taking", "refused", "silent"].includes(view.phase))) view.phase = settledPhase;
    if (view.device !== info.device) view.applied = view.seen = null;
    view.device = info.device;
    view.name = info.name;
    this.drawView(view);
    if (made) {
      // Your other Mac hears this Mac is viewing it, and starts sending its live view.
      this.publishLiveSoon(true);
      this.readViews().catch(error => log(`view: ${error}`));
    }
  },

  buildView(win, browser) {
    const doc = win.document;
    if (!win.limaViewOnlySheet) {
      win.limaViewOnlySheet = true;
      try { win.windowUtils.loadSheetUsingURIString(VIEW_SHEET, win.windowUtils.AUTHOR_SHEET); } catch (error) { log(`sheet: ${error}`); }
    }
    const html = (name, attrs = {}) => {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", name);
      for (const [attr, value] of Object.entries(attrs)) node.setAttribute(attr, value);
      return node;
    };
    const edge = html("div", { class: "lima-viewonly-edge", "aria-hidden": "true" });
    edge.append(html("span", { class: "lima-viewonly-frame" }));
    const bar = html("div", { class: "lima-viewonly-bar", role: "status", "aria-live": "polite" });
    // Three beats that move while the other Mac does something, and rest when it doesn't.
    const glyph = html("span", { class: "lima-viewonly-glyph", "aria-hidden": "true" });
    glyph.append(html("i"), html("i"), html("i"));
    const doing = html("span", { class: "lima-viewonly-doing", "aria-hidden": "true" });
    // The other Mac's pointer, with its name, and the field it's in.
    const presence = html("div", { class: "lima-viewonly-presence", "aria-hidden": "true" });
    const field = html("span", { class: "lima-viewonly-field" });
    const pointer = html("span", { class: "lima-viewonly-pointer" });
    const pointerName = html("b");
    pointer.append(html("i"), pointerName);
    presence.append(field, pointer);
    const copy = html("p", { class: "lima-viewonly-copy" });
    const title = html("strong");
    const detail = html("span");
    copy.append(title, detail);
    const action = html("button", { class: "lima-viewonly-action", type: "button" });
    const progress = html("span", { class: "lima-viewonly-progress", "aria-hidden": "true" });
    bar.append(glyph, copy, doing, action, progress);
    const view = { win, browser, edge, bar, title, detail, action, doing, presence, field, pointer, pointerName, gap: 0 };
    action.addEventListener("click", () => {
      const tab = view.tab;
      if (!tab || view.phase === "taking") return;
      this.takeOver(win, tab, { device: view.device, name: view.name }).catch(error => {
        view.phase = "refused";
        view.reason = String(error?.message ?? error);
        this.drawView(view);
      });
    });
    browser.parentNode.append(edge, presence, bar);
    // The bar gets its own strip above the page instead of covering its
    // first lines (a heading, a site's menu): the page steps down while it's
    // view only and back as it goes live. (Set on the element: Zen's own
    // rules for a browser's margin win over a sheet's.)
    // The bar sits under whatever the stack already shows at the top (the
    // find pill, a page's toolbar), so the gap is measured, not fixed.
    // The bar settles after the page and its stack lay out (and moves when
    // the find pill opens), so the gap is fitted now, over the next frames
    // and each time the bar is drawn.
    const fit = () => this.fitGap(view);
    win.requestAnimationFrame(() => { fit(); win.requestAnimationFrame(fit); });
    win.setTimeout(fit, 400);
    // In: the bar drops a little into place and the edge fades in; under
    // Reduce Motion nothing travels, both crossfade. The edge's parts fade
    // one by one (a fading parent would stop their blur drawing).
    const enter = { duration: MOTION.open, easing: "cubic-bezier(.2, .8, .25, 1)" };
    bar.animate(reducedMotion(win) ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], enter);
    for (const part of edge.children) part.animate([{ opacity: 0 }, { opacity: 1 }], { ...enter, duration: MOTION.settle });
    return view;
  },

  /** Moves the page down just far enough that the bar covers none of it. */
  fitGap(view) {
    const { browser, bar } = view;
    if (!bar.isConnected || live.views.get(browser) !== view) return;
    const barBox = bar.getBoundingClientRect(), page = browser.getBoundingClientRect();
    if (!barBox.height || !page.height) return;
    // Where the page would start without its gap, and the gap it needs.
    const want = Math.max(0, Math.ceil(barBox.bottom + 8 - (page.top - view.gap)));
    if (Math.abs(want - view.gap) < 2) return;
    view.gap = want;
    browser.style.marginBlockStart = `${want}px`;
  },

  drawView(view) {
    // (A tab just brought to front lays out on the next frame.)
    this.fitGap(view);
    view.win.requestAnimationFrame(() => this.fitGap(view));
    const words = viewOnlyWords(view.phase, view.name, view.reason);
    view.title.textContent = words.title;
    view.detail.textContent = words.detail;
    view.action.textContent = words.action;
    view.action.hidden = !words.action;
    view.bar.toggleAttribute("data-busy", !!words.busy);
    if (words.tone) view.bar.dataset.tone = words.tone; else delete view.bar.dataset.tone;
    view.bar.dataset.phase = view.phase;
    view.pointerName.textContent = view.name;
    view.bar.setAttribute("aria-label", `${words.title}. ${words.detail}`);
  },

  removeView(browser) {
    const view = live.views.get(browser);
    if (!view) return;
    live.views.delete(browser);
    const { win, bar, edge } = view;
    this.hidePresence(browser, view);
    view.presence.remove();
    const gone = () => { bar.remove(); edge.remove(); };
    // The page takes its strip back as the bar fades, not after.
    view.browser.style.marginBlockStart = "";
    if (!bar.isConnected || win.closed) { gone(); return; }
    // Out: a crossfade (and a short lift without Reduce Motion), so the page is simply live again.
    const frames = reducedMotion(win) ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1 }, { opacity: 0, transform: "translateY(-4px)" }];
    const animation = bar.animate(frames, { duration: MOTION.settle, easing: "cubic-bezier(.5, 0, .75, .2)", fill: "forwards" });
    for (const part of edge.children) part.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MOTION.settle, fill: "forwards" });
    animation.finished.then(gone, gone);
    if (view.began) live.timing.push({ live: Date.now() - view.began });
    this.shareViews();
    this.publishLiveSoon(true);
  },

  /** The browsers whose pages are view only, and the one this Mac holds
   * while another Mac follows it, for each page's frames
   * (LimaViewOnlyChild), and a direct word to the frames already there. */
  shareViews() {
    const ids = [...live.views.keys()].map(browser => browser.browserId).filter(Boolean).sort();
    const watched = live.watch?.browser?.browserId ? [live.watch.browser.browserId] : [];
    const text = JSON.stringify(ids), watchText = JSON.stringify(watched);
    if (text === live.shared && watchText === live.watchShared) return;
    const before = new Set(JSON.parse(live.shared || "[]")), watchedBefore = new Set(JSON.parse(live.watchShared || "[]"));
    live.shared = text;
    live.watchShared = watchText;
    if ((ids.length || watched.length) && !live.actor) {
      ChromeUtils.registerWindowActor(VIEW_ACTOR, {
        parent: { esModuleURI: "resource://lima/actors/LimaViewOnlyParent.sys.mjs" },
        child: { esModuleURI: "resource://lima/actors/LimaViewOnlyChild.sys.mjs", events: { DOMDocElementInserted: { capture: true }, pageshow: {} } },
        matches: ["http://*/*", "https://*/*"],
        allFrames: true,
        messageManagerGroups: ["browsers"],
        safeForUntrustedWebProcess: true,
      });
      live.actor = true;
    }
    try {
      Services.ppmm.sharedData.set(VIEW_KEY, ids);
      Services.ppmm.sharedData.set(WATCH_KEY, watched);
      Services.ppmm.sharedData.flush();
    } catch (error) { log(`share: ${error}`); }
    const now = new Set(ids), watching = new Set(watched);
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || !win.gBrowser) continue;
      for (const browser of win.gBrowser.browsers) {
        const id = browser.browserId;
        if (now.has(id) !== before.has(id)) this.tellFrames(browser, "set", now.has(id));
        if (watching.has(id) !== watchedBefore.has(id)) this.tellFrames(browser, "watch", watching.has(id));
      }
    }
    if (!ids.length && !watched.length && live.actor) {
      // Nothing is view only or followed: every page's listeners go with the actor.
      try { ChromeUtils.unregisterWindowActor(VIEW_ACTOR); } catch {}
      live.actor = false;
    }
  },

  tellFrames(browser, name, on) {
    let contexts = [];
    try { contexts = browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? []; } catch {}
    for (const context of contexts) {
      try { context.currentWindowGlobal?.getActor(VIEW_ACTOR).sendAsyncMessage(name, { on }); } catch {}
    }
  },

  /** The page's top frame actor, or null. */
  topActor(browser) {
    try { return browser.browsingContext?.currentWindowGlobal?.getActor(VIEW_ACTOR) ?? null; } catch { return null; }
  },

  /** The first click or key in a view-only page: Take Over (or Take Back,
   * or Try Again), as the bar's button does. One under way is nudged. */
  activate(browser) {
    const view = live.views.get(browser);
    if (!view?.tab) return;
    if (view.phase === "taking") { this.nudge(browser); return; }
    live.log.push({ key: view.key, activated: Date.now() });
    this.takeOver(view.win, view.tab, { device: view.device, name: view.name }).catch(error => {
      view.phase = "refused";
      view.reason = String(error?.message ?? error);
      this.drawView(view);
    });
  },

  // MARK: Live view: the page this Mac holds, followed by the Macs viewing it

  /** Watches the page in front while another Mac views it; stops (and
   * clears what it sent) when none does or the page changes. */
  updateWatch(now = Date.now()) {
    const tab = live.front.tab;
    const win = frontWindow();
    let target = null;
    if (this.liveOn() && win && tab && win.gBrowser?.selectedTab === tab && !tab.closing && tab.linkedPanel && tab.linkedBrowser && !live.views.has(tab.linkedBrowser)
      && !inVault(tab) && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      const key = presenceKey(lazy.tabURL(tab));
      const watchers = viewWatchers(live.macs, key, { now });
      if (watchers.length) target = { tab, browser: tab.linkedBrowser, key, watchers: watchers.join(",") };
    }
    const was = live.watch;
    if (was && target && was.browser === target.browser && was.key === target.key) {
      // Someone new follows it: what was sent may have expired on the relay.
      if (was.watchers !== target.watchers) { was.watchers = target.watchers; if (was.state) this.publishViewSoon(); }
      return;
    }
    if (was) {
      was.win?.clearTimeout(was.timer);
      if (!target) lazy.LimaBridge.request("sync.view.publish", {}).catch(() => {});
    }
    live.watch = target ? { ...target, win, seq: was?.seq ?? 0, state: null, sentAt: 0, timer: null } : null;
    this.shareViews();
  },

  /** The page this Mac holds scrolled or a field changed (LimaViewOnlyChild). */
  viewChanged(browser, state) {
    const watch = live.watch;
    if (!watch || watch.browser !== browser || !state) return;
    if (presenceKey(lazy.tabURL(watch.tab)) !== watch.key) return;
    watch.state = { scroll: { x: Number(state.scroll?.x) || 0, y: Number(state.scroll?.y) || 0 }, fields: viewFields(state.fields), ...viewPresence(state) };
    this.publishViewSoon();
  },

  /** At once after a quiet moment, else VIEW_EVERY_MS after the last. */
  publishViewSoon() {
    const watch = live.watch;
    if (!watch || watch.timer) return;
    const wait = Math.max(0, watch.sentAt + VIEW_EVERY_MS - Date.now());
    watch.timer = watch.win.setTimeout(() => {
      watch.timer = null;
      if (live.watch !== watch || !watch.state) return;
      watch.sentAt = Date.now();
      watch.seq += 1;
      const sent = JSON.stringify(watch.state);
      lazy.LimaBridge.request("sync.view.publish", { key: watch.key, url: lazy.tabURL(watch.tab), ...watch.state, seq: watch.seq })
        .then(() => { live.sentViews++; watch.last = sent; }, error => log(`view publish: ${error}`));
    }, wait);
  },

  /** What the Macs holding the pages viewed here sent; each view-only page
   * takes its Mac's, when it's newer. Pushes can cross: only the latest
   * read counts. */
  async readViews() {
    if (!live.views.size || !this.liveOn()) return;
    const asked = ++live.viewAsked;
    const answer = await lazy.LimaBridge.request("sync.view.others").catch(() => null);
    if (asked !== live.viewAsked || !answer) return;
    live.viewStates = answer.views ?? [];
    for (const browser of live.views.keys()) this.applyView(browser);
  },

  /** Puts the live view another Mac sent in this view-only page. */
  applyView(browser, state = null) {
    const view = live.views.get(browser);
    if (!view?.tab || inVault(view.tab) || lazy.PrivateBrowsingUtils.isWindowPrivate(view.win)) return false;
    state ??= live.viewStates.find(item => item.device === view.device && item.key === view.key) ?? null;
    if (!state || state.key !== view.key) return false;
    const actor = this.topActor(browser);
    if (!actor) return false;
    // A page that loaded again takes the same view again.
    if (!newerView(state, view.applied) && view.appliedTo === actor) return false;
    view.applied = { at: state.at, seq: state.seq };
    view.appliedTo = actor;
    view.following = Date.now();
    const seen = { scroll: state.scroll, fields: state.fields, ...viewPresence(state) };
    const doing = viewActivity(view.seen, seen);
    // The page there loaded again or changed: this copy does too, then takes the view again.
    const turned = !!view.seen?.turn && seen.turn > view.seen.turn;
    view.seen = seen;
    if (doing) this.showDoing(view, doing);
    if (turned && this.freshen(view)) return true;
    actor.sendQuery("apply", seen).then(at => this.drawPresence(view, at, seen), () => {});
    live.viewLog.push({ key: view.key, at: Number(state.at) || 0, seq: Number(state.seq) || 0, applied: Date.now(), fields: (state.fields ?? []).map(field => field.f) });
    if (live.viewLog.length > 200) live.viewLog.splice(0, live.viewLog.length - 200);
    return true;
  },

  /** Loads a view-only page again, quietly: at most every FRESHEN_MS (the
   * last change in between still counts), and never one a form's answer made. */
  freshen(view) {
    const { browser, win } = view;
    const wait = (view.freshAt ?? 0) + FRESHEN_MS - Date.now();
    if (wait > 0) {
      view.freshTimer ??= win.setTimeout(() => { view.freshTimer = null; if (live.views.get(browser) === view) this.freshen(view); }, wait);
      return false;
    }
    try {
      const history = browser.browsingContext?.sessionHistory;
      if (history?.getEntryAtIndex(history.index)?.postData) return false;
      view.freshAt = Date.now();
      live.freshened++;
      this.hidePresence(browser);
      browser.reload();
      return true;
    } catch (error) { log(`freshen: ${error}`); return false; }
  },

  /** "Typing", "Scrolling": what the other Mac is doing, and the frame and beats that move with it. */
  showDoing(view, words) {
    const { win, bar, edge, doing } = view;
    doing.textContent = words;
    bar.toggleAttribute("data-live", true);
    edge.toggleAttribute("data-live", true);
    win.clearTimeout(view.doingTimer);
    view.doingTimer = win.setTimeout(() => { bar.removeAttribute("data-live"); edge.removeAttribute("data-live"); }, DOING_MS);
  },

  /** The other Mac's pointer and field over the page. `at` is where the page
   * says they are, in its own pixels; the browser may be zoomed. */
  drawPresence(view, at, seen) {
    if (live.views.get(view.browser) !== view || !at?.width) return;
    const { win, browser, presence, pointer, field } = view;
    const page = browser.getBoundingClientRect(), stack = presence.getBoundingClientRect();
    const scale = page.width / at.width, left = page.left - stack.left, top = page.top - stack.top;
    const inside = at.pointer && at.pointer.y >= 0 && at.pointer.y <= at.height;
    presence.toggleAttribute("data-pointer", !!inside);
    if (inside) {
      pointer.style.translate = `${Math.round(left + at.pointer.x * scale)}px ${Math.round(top + at.pointer.y * scale)}px`;
      if ((seen.pointer?.t ?? 0) > (view.presses ?? Infinity) && !reducedMotion(win)) {
        pointer.firstChild.animate([{ scale: 1 }, { scale: .8 }, { scale: 1 }], { duration: MOTION.settle });
      }
    }
    view.presses = seen.pointer?.t ?? 0;
    presence.toggleAttribute("data-field", !!at.focus);
    if (at.focus) Object.assign(field.style, { left: `${left + at.focus.x * scale - 3}px`, top: `${top + at.focus.y * scale - 3}px`, width: `${at.focus.width * scale + 6}px`, height: `${at.focus.height * scale + 6}px` });
    presence.style.clipPath = `inset(${Math.max(0, Math.round(top))}px 0 0 0)`;
    win.clearTimeout(view.presenceTimer);
    view.presenceTimer = win.setTimeout(() => this.hidePresence(browser), PRESENCE_MS);
  },

  hidePresence(browser, view = live.views.get(browser)) {
    if (!view) return;
    view.win.clearTimeout(view.presenceTimer);
    view.presence.removeAttribute("data-pointer");
    view.presence.removeAttribute("data-field");
  },

  /** A click or key a view-only page kept out: the bar says why, once more. */
  nudge(browser) {
    const view = live.views.get(browser);
    if (!view?.bar.isConnected) return;
    const frames = reducedMotion(view.win)
      ? [{ backgroundColor: "var(--lima-elevated)" }, { backgroundColor: "color-mix(in srgb, var(--lima-bg) 92%, transparent)" }]
      : [{ transform: "none" }, { transform: "scale(1.012)" }, { transform: "none" }];
    view.bar.animate(frames, { duration: MOTION.settle * 1.5, easing: "ease-out" });
    live.nudged++;
  },

  /** Asks the Mac using this page to hand it over, then makes it live here
   * where that Mac left off: a page that was following that Mac live stays
   * as it is (with the last moment's view), any other opens with that Mac's
   * page state. The bar shows each step. */
  async takeOver(win, tab, target = null) {
    const key = presenceKey(lazy.tabURL(tab));
    const info = target ?? (key && live.marks.get(key));
    if (!key || !info?.device) throw new Error("That page isn't open on another Mac.");
    const began = Date.now();
    const view = live.views.get(tab.linkedBrowser);
    const step = (phase, reason = "") => { if (view && live.views.get(tab.linkedBrowser) === view) { view.phase = phase; view.reason = reason; this.drawView(view); } };
    step("taking");
    const answer = new Promise(resolve => {
      live.waiting.set(key, resolve);
      win.setTimeout(() => { if (live.waiting.get(key) === resolve) { live.waiting.delete(key); resolve(null); } }, ANSWER_MS);
    });
    try {
      await lazy.LimaBridge.request("sync.message.send", { to: info.device, type: "takeover-request", body: { key, url: lazy.tabURL(tab) } });
    } catch (error) {
      live.waiting.delete(key);
      step("silent");
      throw error;
    }
    const message = await answer;
    live.log.push({ key, answer: message?.type ?? "none", ms: Date.now() - began });
    let words;
    if (message?.type === "takeover-state" && message.body?.item?.url) {
      // Yours from now: this Mac holds the page while it stays in front.
      if (win.gBrowser.selectedTab !== tab) win.gBrowser.selectedTab = tab;
      this.noteFront();
      live.took.set(key, Date.now());
      live.handedOff.delete(key);
      const browser = tab.linkedBrowser;
      const following = !!view?.applied && !!tab.linkedPanel && !tab.hasAttribute("pending") && presenceKey(browser?.currentURI?.spec) === key;
      if (following) {
        // Already where that Mac was: the page keeps its state, with the last moment's view.
        if (message.body.live) this.applyView(browser, { ...message.body.live, key, device: view.device, at: Date.now(), seq: Infinity });
      } else {
        lazy.SessionStore.setTabState(tab, tabStateFromItem(message.body.item, tab.userContextId || 0));
        this.restoreScroll(win, [tab], [message.body.item]);
      }
      live.log.push({ key, kept: following });
      words = `Took over from ${info.name}`;
      if (view) { view.phase = "held"; view.began = began; }
      this.mark();
      if (view && live.views.get(tab.linkedBrowser) === view) this.removeView(tab.linkedBrowser);
    } else if (message?.type === "takeover-refused") {
      words = `${info.name} kept it: ${message.body?.reason ?? "it said no"}`;
      step("refused", message.body?.reason ?? "");
    } else {
      words = `${info.name} didn't answer. The page here is as it was.`;
      step("silent");
    }
    this.publishLive().catch(() => {});
    // The bar said it; a page that had no bar (⌘K's new tab) gets a notice.
    if (!view) lazy.showSidebarNotice(win, { title: words, tone: message?.type === "takeover-state" ? undefined : "bad" });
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
   * in a call, and stop claiming it here. Its tab here stays as it is,
   * view only, saying who took it, with Take Back. */
  async handOver(message) {
    const key = message.body?.key;
    let found = null, win = null;
    // The tab in front first, then any other.
    const candidates = [];
    for (const candidate of Services.wm.getEnumerator("navigator:browser")) {
      if (candidate.closed || lazy.PrivateBrowsingUtils.isWindowPrivate(candidate)) continue;
      for (const item of candidate.gBrowser.tabs) if (!item.closing && presenceKey(lazy.tabURL(item)) === key) candidates.push([item, candidate]);
    }
    [found, win] = candidates.find(([item, candidate]) => item === candidate.gBrowser.selectedTab) ?? candidates[0] ?? [null, null];
    // What was typed in the last moment reaches SessionStore first (briefly: a stuck page doesn't hold the answer up).
    const flush = found?.linkedPanel ? win.gBrowser.TabStateFlusher?.flush : null;
    if (flush) await Promise.race([flush.call(win.gBrowser.TabStateFlusher, found.linkedBrowser).catch(() => {}), new Promise(resolve => win.setTimeout(resolve, 400))]);
    // The page's live view as it is now, for a Mac that was following it.
    let view = null;
    if (found && live.watch?.browser === found.linkedBrowser) {
      const actor = this.topActor(found.linkedBrowser);
      if (actor) view = await Promise.race([actor.sendQuery("snapshot").catch(() => null), new Promise(resolve => win.setTimeout(() => resolve(null), 300))]);
    }
    const reply = answerTakeOver(message.body, found && { inCall: !!lazy.callProtection(found), item: this.itemsFor([found])[0],
      live: view && !inVault(found) ? { scroll: view.scroll, fields: viewFields(view.fields) } : null });
    await lazy.LimaBridge.request("sync.message.send", { to: message.from, type: reply.type, body: reply.body });
    live.log.push({ key, handed: reply.type });
    if (reply.type !== "takeover-state") return;
    live.handedOff.set(key, { at: Date.now(), device: message.from, name: message.name ?? "your other Mac" });
    live.took.delete(key);
    const shown = found === win.gBrowser.selectedTab;
    if (!shown) { try { win.gBrowser.discardBrowser(found); } catch {} }
    this.mark();
    this.publishLive().catch(() => {});
    if (!shown) lazy.showSidebarNotice(win, { title: `Continued on ${message.name ?? "your other Mac"}`, detail: found.label || lazy.tabURL(found) });
  },

  /** For tests. */
  debug() { return { status: state.status, received: state.received, pairRequests: state.pairRequests, opened: state.opened.length, scrolled: state.scrolled,
    live: { macs: live.macs, me: live.me, marks: [...live.marks], log: live.log, handedOff: [...live.handedOff.keys()], took: [...live.took.keys()], timing: live.timing,
      nudged: live.nudged, freshened: live.freshened, actor: live.actor, sentViews: live.sentViews, viewLog: live.viewLog.slice(-20),
      watch: live.watch ? { url: lazy.tabURL(live.watch.tab), key: live.watch.key, watchers: live.watch.watchers, seq: live.watch.seq, state: live.watch.state } : null,
      views: [...live.views.values()].map(view => ({ url: lazy.tabURL(view.tab), phase: view.phase, name: view.name, title: view.title.textContent,
        detail: view.detail.textContent, action: view.action.hidden ? "" : view.action.textContent, busy: view.bar.hasAttribute("data-busy"),
        selected: view.tab === view.win.gBrowser.selectedTab, shown: view.bar.isConnected })) } }; },
};
