/* Tab snoozing: a tab you snooze closes now and comes back, as a temporary
 * tab with its history, at the time you chose. Right-click a tab → Snooze,
 * or ⌘K. Snoozed tabs are kept in the profile (lima-snoozed.json), so they
 * wake after a restart too; one whose time passed while Lima was closed
 * comes back when Lima next opens. A tab that wakes opens in the
 * background with a toast, and never takes focus from what you're doing,
 * in Lima or in another app. Private windows don't snooze, and a tab in a
 * call never closes. Snoozed tabs aren't Browsing Rewind's closed tabs. */
import { dueSnoozes, MAX_SNOOZED, nextCheck, snoozeChoices, snoozeRecord, wakeLabel } from "resource://lima-ui/snooze.sys.mjs";
import { LimaZen } from "resource://lima/LimaZenAdapter.sys.mjs";
import { LimaSignal } from "resource://lima/LimaSignal.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  callProtection: "resource://lima/LimaCallProtection.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  mainWindow: "resource://lima/LimaTabs.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
  tabTitle: "resource://lima/LimaTabs.sys.mjs",
});
Object.defineProperty(lazy, "sidebar", { get: () => ChromeUtils.importESModule("resource://lima/LimaSidebar.sys.mjs") });

/** Marks a tab closing because it's snoozed, so Rewind doesn't list it. */
export const SNOOZING = "lima-snoozing";
const MENU_ICON = name => `resource://lima-ui/icons/menu/${name}.svg`;
const file = () => PathUtils.join(PathUtils.profileDir, "lima-snoozed.json");
/** A page's saved state larger than this comes back by its address alone. */
const STATE_LIMIT = 120_000;

let list = [];
let loaded = null;
let timer = null;
let writing = Promise.resolve();

function load() {
  loaded ??= IOUtils.readJSON(file()).then(saved => {
    list = (Array.isArray(saved) ? saved : []).map(snoozeRecord).filter(Boolean);
  }, () => { list = []; });
  return loaded;
}

function save() {
  const copy = list.slice(0, MAX_SNOOZED);
  writing = writing.then(() => IOUtils.writeJSON(file(), copy, { tmpPath: `${file()}.tmp` })).catch(error =>
    Services.console.logStringMessage(`[lima] snooze save: ${error}`));
  return writing;
}

const usable = win => win && !win.closed && win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win) &&
  !win.document.documentElement.hasAttribute("lima-mini");

/** The window a tab wakes into: the last one you used, never a private one. */
function homeWindow() {
  const win = lazy.mainWindow();
  return usable(win) ? win : [...Services.wm.getEnumerator("navigator:browser")].find(usable) ?? null;
}

function schedule() {
  if (timer) lazy.clearTimeout(timer);
  timer = null;
  const wait = nextCheck(list);
  if (wait !== null) timer = lazy.setTimeout(() => { timer = null; wake(); }, wait);
}

/** Opens one snoozed tab in `win`, in the background, with its history. */
function reopen(win, item) {
  const tab = win.gBrowser.addTab(item.url, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
    createLazyBrowser: true, inBackground: true, skipAnimation: true, userContextId: item.userContextId ?? 0, lazyTabTitle: item.title });
  LimaZen.moveTabToSpace(win, tab, LimaZen.activeSpaceId(win));
  if (item.state?.entries?.length) {
    try { lazy.SessionStore.setTabState(tab, { ...item.state, groupId: undefined, hidden: false, pinned: false }); } catch {}
  }
  // Back from snooze: its row glows (the signal light's steady strength) and
  // carries the snoozed badge until you get to it.
  tab.setAttribute("lima-woke", "");
  win.requestAnimationFrame(() => LimaSignal.glow(tab, { until: () => tab.selected || !tab.isConnected }));
  const clear = event => {
    if (event.target !== tab) return;
    tab.removeAttribute("lima-woke");
    win.gBrowser.tabContainer.removeEventListener("TabSelect", clear);
  };
  win.gBrowser.tabContainer.addEventListener("TabSelect", clear);
  return tab;
}

/** Brings back every tab whose time has come. Waits for a window; returns how many woke. */
async function wake({ ids = null } = {}) {
  await load();
  const win = homeWindow();
  const { due, waiting } = ids ? { due: list.filter(item => ids.includes(item.id)), waiting: list.filter(item => !ids.includes(item.id)) }
    : dueSnoozes(list);
  if (!due.length || !win) { schedule(); return 0; }
  await LimaZen.ready(win).catch(() => {});
  list = waiting;
  await save();
  const tabs = due.map(item => reopen(win, item));
  schedule();
  const title = tabs.length === 1 ? "Back from snooze" : `${tabs.length} tabs back from snooze`;
  lazy.sidebar.showSidebarNotice(win, { title, detail: tabs.length === 1 ? due[0].title : "",
    actions: [["Show", () => { if (tabs[0]?.isConnected) win.gBrowser.selectedTab = tabs[0]; }]] });
  return tabs.length;
}

/** Snoozes `tabs` until `until`. Tabs in a call, Essentials and Lima's
 * own pages stay. Returns { snoozed, kept, ids } and shows a toast with Undo. */
async function snooze(win, tabs, until, { quiet = false } = {}) {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) throw new Error("Private windows don't snooze tabs.");
  await load();
  const chosen = [], records = [];
  for (const tab of tabs) {
    if (!tab?.isConnected || tab.closing || tab.hasAttribute("zen-essential") || tab.hasAttribute("zen-empty-tab")) continue;
    if (lazy.callProtection(tab)) continue;
    let state = null, title = lazy.tabTitle(tab);
    try {
      const saved = JSON.parse(lazy.SessionStore.getTabState(tab));
      state = Object.fromEntries(["entries", "index", "scroll", "formdata", "userContextId"].filter(name => name in saved).map(name => [name, saved[name]]));
      if (JSON.stringify(state).length > STATE_LIMIT) state = null;
    } catch {}
    const record = snoozeRecord({ id: Services.uuid.generateUUID().toString().slice(1, -1), url: lazy.tabURL(tab), title,
      until, state, userContextId: Number(tab.getAttribute("usercontextid")) || 0 });
    if (!record) continue;
    chosen.push(tab);
    records.push(record);
  }
  if (chosen.length) {
    list = [...list, ...records].slice(-MAX_SNOOZED);
    await save();
    for (const tab of chosen) tab.setAttribute(SNOOZING, "");
    win.gBrowser.removeTabs(chosen, { animate: true });
    schedule();
  }
  const result = { snoozed: chosen.length, kept: tabs.length - chosen.length, ids: records.map(item => item.id) };
  if (!quiet) {
    if (!chosen.length) lazy.sidebar.showSidebarNotice(win, { title: "Nothing snoozed", detail: tabs.length ? "A tab in a call or an Essential stays open" : "" });
    else {
      lazy.sidebar.showSidebarNotice(win, { title: `${chosen.length === 1 ? "Snoozed" : `${chosen.length} tabs snoozed`} until ${wakeLabel(until)}`,
        detail: result.kept ? `${result.kept} kept open` : "",
        actions: [["Undo", () => LimaSnooze.wakeNow(result.ids, { select: true })]] });
    }
  }
  return result;
}

export const LimaSnooze = {
  /** Wakes tabs that came due while Lima was closed, and keeps a timer for the rest. */
  install(win) {
    if (!usable(win)) return;
    load().then(() => LimaZen.ready(win)).then(() => wake(), () => {});
  },

  snooze,
  choices: (now = Date.now()) => snoozeChoices(now),
  async list() { await load(); return list.map(({ state, ...item }) => item).sort((a, b) => a.until - b.until); },

  /** Brings back these snoozed tabs (or all of them) now. */
  async wakeNow(ids = null, { select = false } = {}) {
    await load();
    const win = homeWindow();
    const chosen = ids ? list.filter(item => ids.includes(item.id)) : list;
    if (!win || !chosen.length) return 0;
    list = list.filter(item => !chosen.includes(item));
    await save();
    const tabs = chosen.map(item => reopen(win, item));
    if (select && tabs[0]) win.gBrowser.selectedTab = tabs[0];
    schedule();
    return tabs.length;
  },

  /** For tests: checks for due tabs now. */
  wakeDue: () => wake(),

  /** The tab menu's Snooze ▸ submenu, for the tabs `targets()` returns. */
  menu(win, targets) {
    const doc = win.document;
    const menu = doc.createXULElement("menu");
    menu.id = "lima-tabctx-snooze";
    menu.setAttribute("label", "Snooze");
    menu.setAttribute("image", MENU_ICON("clock"));
    menu.classList.add("menu-iconic", "lima-menuitem");
    const popup = doc.createXULElement("menupopup");
    popup.id = "lima-tabctx-snooze-list";
    menu.append(popup);
    popup.addEventListener("popupshowing", event => {
      if (event.target !== popup) return;
      popup.replaceChildren();
      for (const choice of snoozeChoices()) {
        const node = doc.createXULElement("menuitem");
        node.id = `lima-snooze-${choice.id}`;
        node.setAttribute("label", choice.label);
        node.setAttribute("acceltext", wakeLabel(choice.until));
        node.classList.add("lima-menuitem");
        node.addEventListener("command", () => snooze(win, targets(), choice.until).catch(error => lazy.sidebar.failed(win, "Snooze", error)));
        popup.append(node);
      }
    });
    return menu;
  },

  /** ⌘K: one command per choice, and the list of snoozed tabs. */
  commands() {
    const tabsOf = ctx => {
      const tab = ctx.win.gBrowser.selectedTab;
      return tab?.multiselected ? ctx.win.gBrowser.selectedTabs : [tab];
    };
    const forChoice = (id, label) => ({
      id: `snooze-${id}`, title: `Snooze Tab: ${label}`, description: "Close it now; it comes back as a temporary tab, without taking focus",
      icon: "clock", group: "Tabs", order: 8, contexts: ["page", "tabs"], aliases: ["snooze", "remind me later", "later"],
      available: ctx => !ctx?.isPrivate && snoozeChoices().some(choice => choice.id === id),
      run: async ctx => {
        const choice = snoozeChoices().find(item => item.id === id);
        if (!choice) return { notice: "Pick another time." };
        await snooze(ctx.win, tabsOf(ctx), choice.until);
        return undefined;
      },
    });
    return [
      forChoice("later", "Later Today"), forChoice("evening", "This Evening"), forChoice("tomorrow", "Tomorrow"),
      forChoice("weekend", "This Weekend"), forChoice("week", "Next Week"),
      { id: "snoozed", title: "Snoozed Tabs", description: "Tabs you snoozed and when each comes back", icon: "clock", group: "Tabs", order: 8.5,
        aliases: ["snoozed", "sleeping tabs"], available: ctx => !ctx?.isPrivate,
        run: async () => {
          const items = await LimaSnooze.list();
          if (!items.length) return { notice: "No snoozed tabs." };
          return { table: { columns: ["Tab", "Comes back"], rows: items.map(item => [item.title, wakeLabel(item.until)]) } };
        } },
      { id: "snoozed-wake", title: "Bring Back Snoozed Tabs", description: "Open every snoozed tab now", icon: "undo", group: "Tabs", order: 8.6,
        aliases: ["wake snoozed tabs", "unsnooze"], available: ctx => !ctx?.isPrivate,
        run: async () => {
          const count = await LimaSnooze.wakeNow();
          return { notice: count ? `${count} tab${count === 1 ? "" : "s"} back` : "No snoozed tabs." };
        } },
    ];
  },
};
