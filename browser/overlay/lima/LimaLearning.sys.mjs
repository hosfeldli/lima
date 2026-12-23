/* On-device learning (Settings → Privacy → "Learn from how I organize",
 * off until you turn it on). The models live in the runtime (LimaLearning,
 * encrypted with the rest of your data); this module tells them what you
 * did on purpose and asks them for answers.
 *
 * What teaches it: filing a tab into a folder by hand, moving a tab Cleanup
 * filed somewhere else, undoing a Cleanup that filed by what it learned,
 * choosing a search result or a ⌘K command, coming back to a tab you'd left
 * for a while, bringing pages back from Browsing Rewind, filing or tagging
 * a note, choosing Quick or Keep in Mini Lima (by the app a link came from
 * and its site), and where you read a site's links: a Glance you read and
 * closed, a page you kept or saved in Mini Lima, or one you made a full tab
 * (Glance's Open as Tab, Mini Lima's Open in Lima). Private windows never teach it or ask it anything. It
 * runs only when one of those happens or a screen needs an answer: no
 * timers. What it learned only ranks and places; Folder Rules win, and it
 * never closes, deletes or unloads anything you hadn't already set up.
 *
 * What you teach Lima Search on purpose ("Not what you're looking for?" →
 * Teach Lima, and Not This) is different: a lesson is your instruction, not
 * something inferred, so it's kept and used whether or not learning is on,
 * like a Folder Rule (ui/search-teach.sys.mjs, docs/architecture/learning.md).
 * Private windows neither teach lessons nor use them. */

import { LEARNING_PREF, countFiled } from "resource://lima/ui/learning.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
  LimaCommands: "resource://lima/LimaCommands.sys.mjs",
  LimaTabs: "resource://lima/LimaTabs.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  tabURL: "resource://lima/LimaTabs.sys.mjs",
});

const log = message => Services.console.logStringMessage(`[lima] learning: ${message}`);
/** A tab left this long and then chosen again counts as a revisit. */
export const REVISIT_AFTER_MS = 10 * 60_000;

/** Tabs Cleanup filed by what Lima learned, and where: moving one elsewhere
 * by hand is a correction. */
const learnedPlace = new WeakMap();
/** A Glance read this long and then closed teaches "read in Glance". */
export const GLANCE_READ_MS = 5_000;
/** Open Glance tabs: when they opened, and the observer that notices one
 * opened as a full tab (a page's own pop-ups excluded). */
const glances = new WeakMap();
/** The last revisit scores the runtime gave, by address. */
const revisitCache = new Map();
let synced = null;
/** What you taught Lima Search (newest first), as the runtime last gave
 * it, so Search ranks with it without waiting. */
let lessons = [];

export const learningEnabled = () => Services.prefs.getBoolPref(LEARNING_PREF, false);
const privateWindow = win => !win || lazy.PrivateBrowsingUtils.isWindowPrivate(win);
const plain = tab => ({ id: tab.id || tab.linkedPanel || "", url: lazy.tabURL(tab) ?? "", title: tab.label ?? "" });

/** Tells the runtime whether to learn (it refuses everything while off). */
function sync() {
  const enabled = learningEnabled();
  if (synced === enabled) return;
  synced = enabled;
  if (!enabled) revisitCache.clear();
  lazy.LimaBridge.request("learning.setEnabled", { enabled }).catch(error => { synced = null; log(error); });
}

/** Tabs Cleanup filed by what Lima learned, today and yesterday only, for
 * Today's "Filed 6 tabs the way you do". A count, nothing about the tabs. */
const FILED_PREF = "lima.learning.filedByDay";
const dayKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
function days() {
  const now = new Date();
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  return { day: dayKey(now), yesterday: dayKey(before) };
}
function readFiled() {
  try { return JSON.parse(Services.prefs.getStringPref(FILED_PREF, "{}")) ?? {}; } catch { return {}; }
}
function countFiledToday(add) {
  const { day, yesterday } = days();
  const next = countFiled(readFiled(), day, yesterday, add);
  next[day] = Math.max(0, next[day]);
  Services.prefs.setStringPref(FILED_PREF, JSON.stringify(next));
}

function record(win, data) {
  if (!learningEnabled() || privateWindow(win)) return Promise.resolve(null);
  return lazy.LimaBridge.request("learning.record", data).catch(error => { log(`${data.kind}: ${error}`); return null; });
}

export const LimaLearning = {
  install(win) {
    if (!this.observing) {
      this.observing = true;
      Services.prefs.addObserver(LEARNING_PREF, sync);
      sync();
    }
    if (privateWindow(win) || win.limaLearning) return;
    win.limaLearning = true;
    if (!this.commandRegistered) {
      this.commandRegistered = true;
      try {
        lazy.LimaCommands.register({ id: "search:taught", title: "What You Taught Search", icon: "spark", group: "Privacy",
          description: "Results you put first or said Not This to, with Forget on each, in Settings.",
          aliases: ["taught results", "search lessons", "teach search", "not this"],
          run: ctx => { lazy.LimaTabs.openOrFocus(ctx.win, "about:lima?view=integrations&section=privacy"); return null; } });
      } catch (error) { log(`command: ${error}`); }
    }
    // Coming back to a tab you'd left for a while: a revisit.
    let previous = win.gBrowser.selectedTab;
    const onSelect = event => {
      const tab = event.target;
      const now = Date.now();
      if (previous && previous !== tab) previous.limaLeftAt = now;
      previous = tab;
      if (!learningEnabled() || !tab.limaLeftAt || now - tab.limaLeftAt < REVISIT_AFTER_MS) return;
      const url = lazy.tabURL(tab) ?? "";
      if (/^https?:/.test(url)) record(win, { kind: "revisit", url });
    };
    win.gBrowser.tabContainer.addEventListener("TabSelect", onSelect);
    // Where you read a site's links: a Glance you opened (not a page's own
    // pop-up), read and closed teaches Glance; one you opened as a full tab
    // teaches the tab. Zen says when a Glance opens and closes; opening it
    // as a tab only takes its attribute away, which one observer per open
    // Glance notices.
    const onGlanceOpen = event => {
      const tab = event.target;
      if (!learningEnabled() || !tab?.hasAttribute?.("zen-glance-tab") || glances.has(tab)) return;
      let popup = false;
      try { popup = !!tab.linkedBrowser?.browsingContext?.opener; } catch {}
      if (popup) return;
      const watch = new win.MutationObserver(() => {
        if (tab.hasAttribute("zen-glance-tab")) return;
        watch.disconnect();
        // Closing takes the attribute away too, just before the tab goes.
        if (tab.closing || !tab.isConnected || !glances.has(tab)) return;
        glances.delete(tab);
        const url = lazy.tabURL(tab) ?? "";
        if (/^https?:/.test(url)) LimaLearning.routed(win, url, "tab", "glance");
      });
      watch.observe(tab, { attributes: true, attributeFilter: ["zen-glance-tab"] });
      glances.set(tab, { at: Date.now(), watch });
    };
    const onGlanceClose = event => {
      const tab = event.target;
      const open = glances.get(tab);
      if (!open) return;
      glances.delete(tab);
      open.watch.disconnect();
      const url = lazy.tabURL(tab) ?? "";
      if (/^https?:/.test(url) && Date.now() - open.at >= GLANCE_READ_MS) LimaLearning.routed(win, url, "glance");
    };
    // On the window: a Glance over an Essential sits outside the tab strip.
    win.addEventListener("GlanceOpen", onGlanceOpen);
    win.addEventListener("GlanceClose", onGlanceClose);
    win.addEventListener("unload", () => {
      const container = win.gBrowser?.tabContainer;
      container?.removeEventListener("TabSelect", onSelect);
      win.removeEventListener("GlanceOpen", onGlanceOpen);
      win.removeEventListener("GlanceClose", onGlanceClose);
    }, { once: true });
  },

  enabled: learningEnabled,

  // MARK: What you taught Lima Search

  /** The lessons, for ranking without waiting; none for a private window. */
  lessons(win) { return privateWindow(win) ? [] : lessons; },

  /** Changes whenever the lessons do (Search asks again when it does). */
  lessonsStamp() { return lessons.map(lesson => lesson.id).join(","); },

  /** Fresh from the runtime (Search opening; Settings or Today may have forgotten one). */
  async loadLessons(win) {
    if (privateWindow(win)) return [];
    try {
      const list = await lazy.LimaBridge.request("learning.lessons");
      lessons = Array.isArray(list) ? list : [];
    } catch (error) { log(`lessons: ${error}`); }
    return lessons;
  },

  /** Teaches Search a lesson ({ kind: "first" | "not", query, target,
   * title, place, source }), whether or not learning is on: it's your
   * instruction. Returns { lesson, replaced }. Never from a private window. */
  async teach(win, lesson) {
    if (privateWindow(win) || !lesson) return null;
    const result = await lazy.LimaBridge.request("learning.teach", lesson);
    await this.loadLessons(win);
    return result;
  },

  /** Forgets lesson `id` and puts back `restore` (what a teach replaced): Undo. */
  async unteach(win, id, restore = []) {
    if (privateWindow(win)) return lessons;
    const list = await lazy.LimaBridge.request("learning.unteach", { ...Number.isInteger(id) ? { id } : {}, ...restore?.length ? { restore } : {} });
    lessons = Array.isArray(list) ? list : lessons;
    return lessons;
  },

  /** You put `tabs` into `folder` by hand (a drag, Move to Folder). A tab
   * Cleanup had filed elsewhere by what it learned makes this a correction. */
  filed(win, tabs, folder) {
    if (!folder?.isZenFolder || folder.isLiveFolder || !learningEnabled() || privateWindow(win)) return;
    const byWrong = new Map();
    for (const tab of tabs) {
      const url = lazy.tabURL(tab) ?? "";
      if (!/^https?:/.test(url)) continue;
      const wrong = learnedPlace.get(tab);
      learnedPlace.delete(tab);
      const key = wrong && wrong !== folder.id ? wrong : "";
      byWrong.set(key, [...byWrong.get(key) ?? [], plain(tab)]);
    }
    for (const [wrong, list] of byWrong) {
      record(win, { kind: "filed", tabs: list, folder: folder.id, folderName: String(folder.label ?? ""), ...wrong ? { wrong } : {} });
    }
  },

  /** After Zen's own drag and drop (`before`: each tab's group id as the
   * drag began): a tab now in another folder was filed by hand; a tab
   * Cleanup had filed by what it learned and you dragged out is a correction. */
  moved(win, tabs, before) {
    if (!learningEnabled() || privateWindow(win)) return;
    for (const tab of tabs) {
      if (!tab?.isConnected || tab.closing) continue;
      const now = tab.group?.isZenFolder ? tab.group : null;
      if ((now?.id ?? null) === (before.get(tab) ?? null)) continue;
      if (now) { this.filed(win, [tab], now); continue; }
      const folder = learnedPlace.get(tab);
      learnedPlace.delete(tab);
      if (folder) record(win, { kind: "unfiled", tabs: [plain(tab)], folder });
    }
  },

  /** Cleanup filed this tab by what Lima learned (Today counts them). */
  placed(tab, folderId) {
    learnedPlace.set(tab, folderId);
    countFiledToday(1);
  },

  /** How many tabs Cleanup filed by what Lima learned, today and yesterday. */
  filedSinceYesterday() {
    const { day, yesterday } = days();
    const record = readFiled();
    return (Number(record[day]) || 0) + (Number(record[yesterday]) || 0);
  },

  /** You undid a Cleanup: each tab it filed by what Lima learned teaches
   * that the folder was wrong for it. */
  undone(win, learned = []) {
    if (learned.length) countFiledToday(-learned.length);
    for (const { url, title, folder } of learned) record(win, { kind: "unfiled", tabs: [{ id: url, url, title }], folder });
  },

  /** Where Cleanup could file `tabs` (plain tabs) among `folders`
   * ([{ id, label }]), for the ones Lima is confident about, or {} (off,
   * private, slow or unavailable: Cleanup goes by its rules). */
  async placements(win, tabs, folders, { timeout = 400 } = {}) {
    if (!learningEnabled() || privateWindow(win) || !tabs.length || !folders.length) return {};
    try {
      const answer = await Promise.race([
        lazy.LimaBridge.request("learning.placements", { tabs: tabs.slice(0, 500).map(({ id, url, title }) => ({ id, url, title })),
          folders: folders.map(({ id, label }) => ({ id, label })) }),
        new Promise(resolve => win.setTimeout(() => resolve(null), timeout)),
      ]);
      return answer ?? {};
    } catch (error) { log(error); return {}; }
  },

  /** How likely you are to come back to each address (0–1), or {}. */
  async revisitScores(win, urls) {
    if (!learningEnabled() || privateWindow(win) || !urls.length) return {};
    try {
      const scores = await lazy.LimaBridge.request("learning.revisitScores", { urls: [...new Set(urls)].slice(0, 2000) });
      for (const [url, score] of Object.entries(scores ?? {})) revisitCache.set(url, score);
      return scores ?? {};
    } catch (error) { log(error); return {}; }
  },

  /** The scores last fetched (Cleanup's review orders by them, without waiting). */
  cachedRevisits() {
    return learningEnabled() ? Object.fromEntries(revisitCache) : {};
  },

  /** You chose Quick or Keep in Mini Lima for a page at `url` that came
   * from `app` ({ bundleId, name }, or null), or put a Quick page away
   * (`amount` 0.25). `corrected`: Lima had opened it the other way because
   * of what it learned. */
  choseMiniMode(win, { app = null, url = "", mode, amount = 1, corrected = false } = {}) {
    if (!/^https?:/.test(url) || !["quick", "kept"].includes(mode)) return Promise.resolve(null);
    return record(win, { kind: "miniMode", url, mode, amount, corrected, ...app?.bundleId ? { app: app.bundleId, appName: app.name ?? "" } : {} });
  },

  /** How to open a Mini Lima page from `app` at `url`: { mode, because } or
   * null (off, unsure, slow: your setting decides). */
  async miniMode(url, { app = null, timeout = 300 } = {}) {
    if (!learningEnabled() || !/^https?:/.test(String(url ?? ""))) return null;
    try {
      return await Promise.race([
        lazy.LimaBridge.request("learning.miniMode", { url, ...app?.bundleId ? { app: app.bundleId } : {} }),
        new Promise(resolve => lazy.setTimeout(() => resolve(null), timeout)),
      ]) ?? null;
    } catch (error) { log(error); return null; }
  },

  /** You read a page from `url`'s site in `to` ("glance", "mini" or "tab"),
   * moving it there from `from`. */
  routed(win, url, to, from = undefined) {
    if (!/^https?:/.test(String(url ?? ""))) return Promise.resolve(null);
    return record(win, { kind: "routed", url, to, ...from ? { from } : {} });
  },

  /** Where you usually read `url`'s site: { to, confidence } or null. */
  async route(win, url) {
    if (!learningEnabled() || privateWindow(win) || !/^https?:/.test(String(url ?? ""))) return null;
    try { return await lazy.LimaBridge.request("learning.route", { url }) ?? null; }
    catch (error) { log(error); return null; }
  },

  /** You ran `command` after typing `query` in ⌘K. */
  choseCommand(win, query, command) {
    const typed = String(query ?? "").trim();
    if (!typed || !command?.id || command.mcp) return;
    record(win, { kind: "command", query: typed.slice(0, 32), id: command.id, title: command.title ?? "" });
  },

  /** Boosts for ⌘K commands for what you typed ({ id: points }), or {}. */
  async commandBoosts(win, query) {
    const typed = String(query ?? "").trim();
    if (!typed || !learningEnabled() || privateWindow(win)) return {};
    try { return await lazy.LimaBridge.request("learning.commandBoosts", { query: typed.slice(0, 32) }) ?? {}; }
    catch { return {}; }
  },
};
